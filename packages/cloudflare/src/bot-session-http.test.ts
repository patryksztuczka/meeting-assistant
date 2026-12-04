import { assert, describe, it } from "@effect/vitest";
import {
  BotSessionMessage,
  BotSessionUnavailableError,
  RecordingPart,
  RecordingPartRejectedError,
} from "@meeting-assistant/core/meetings";
import type { BotSessionDriverApi, Receipt } from "@meeting-assistant/core/meetings";
import { BotReport, BotReportEnvelope } from "@meeting-assistant/domain/meetings/bot-protocol";
import { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { DateTime, Effect, Ref, Schema } from "effect";
import { HttpServerRequest } from "effect/http";

import { botSessionHttp } from "./bot-session-http.ts";

const botSessionId = BotSessionId.make("8a5f1c9e-3b2d-4e7f-9a1b-2c3d4e5f6a7b");

type Outcome = Receipt | "unavailable" | "rejected";

const ORIGIN = "http://bot-session.internal";

const encodeEnvelope = Schema.encodeSync(Schema.fromJsonString(BotReportEnvelope));

const reportBody = (report: BotReport) =>
  encodeEnvelope({
    protocol: 1,
    attempt: 1,
    seq: 4,
    at: DateTime.makeUnsafe("2026-12-04T10:00:00.000Z"),
    report,
  });

const joining = BotReport.cases.Joining.make({});

const wireReport = (attempt: number, report: string) =>
  `{"protocol":1,"attempt":${attempt},"seq":4,"at":"2026-12-04T10:00:00.000Z","report":${report}}`;

const post = (path: string, body: string) =>
  new Request(`${ORIGIN}${path}`, {
    method: "POST",
    body,
    headers: { "content-type": "application/json" },
  });

const postReport = (body: string) => post("/v1/reports", body);

const put = (path: string, body: string | Uint8Array, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}${path}`, { method: "PUT", body, headers });

const serve = (request: Request, outcome: Outcome = "accepted") =>
  Effect.gen(function* () {
    const messages = yield* Ref.make<ReadonlyArray<BotSessionMessage>>([]);
    const parts = yield* Ref.make<ReadonlyArray<RecordingPart>>([]);

    const driver: BotSessionDriverApi = {
      receive: (message) =>
        Effect.gen(function* () {
          yield* Ref.update(messages, (seen) => [...seen, message]);

          if (outcome === "unavailable") {
            return yield* new BotSessionUnavailableError({ botSessionId, cause: "Postgres" });
          }

          return outcome === "rejected" ? "accepted" : outcome;
        }),
      acceptRecordingPart: (part) =>
        Effect.gen(function* () {
          yield* Ref.update(parts, (seen) => [...seen, part]);

          if (outcome === "unavailable") {
            return yield* new BotSessionUnavailableError({ botSessionId, cause: "R2" });
          }

          if (outcome === "rejected") {
            return yield* new RecordingPartRejectedError({
              botSessionId,
              attempt: part.attempt,
              reason: "session_ended",
            });
          }
        }),
    };

    const response = yield* botSessionHttp(driver).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(request),
      ),
    );

    return {
      status: response.status,
      messages: yield* Ref.get(messages),
      parts: yield* Ref.get(parts),
    };
  });

describe("botSessionHttp reports", () => {
  it.effect("hands a known report to the driver and answers 204", () =>
    Effect.gen(function* () {
      const { status, messages } = yield* serve(
        postReport(reportBody(BotReport.cases.InLobby.make({}))),
      );

      assert.strictEqual(status, 204);
      assert.strictEqual(messages.length, 1);
      assert.isTrue(messages.every(BotSessionMessage.guards.BotReported));
    }),
  );

  it.effect("maps every receipt to the status the Bot acts on", () =>
    Effect.gen(function* () {
      const expected: ReadonlyArray<readonly [Receipt, number]> = [
        ["accepted", 204],
        ["stale_attempt", 409],
        ["unknown_report", 202],
        ["unknown_session", 409],
      ];

      for (const [receipt, status] of expected) {
        const served = yield* serve(postReport(reportBody(joining)), receipt);

        assert.strictEqual(served.status, status, receipt);
      }
    }),
  );

  it.effect("passes a report kind it does not know as an unknown report", () =>
    Effect.gen(function* () {
      const { status, messages } = yield* serve(
        postReport(wireReport(2, `{"_tag":"ScreenShared","by":"Ana"}`)),
        "unknown_report",
      );

      assert.strictEqual(status, 202);
      assert.deepStrictEqual(messages, [
        BotSessionMessage.cases.UnknownReport.make({ attempt: 2, seq: 4, tag: "ScreenShared" }),
      ]);
    }),
  );

  it.effect("reads NotAdmitted with the Bot's reason and without one from an older Bot", () =>
    Effect.gen(function* () {
      const reasonOf = (message: BotSessionMessage) =>
        BotSessionMessage.guards.BotReported(message) &&
        BotReport.guards.NotAdmitted(message.envelope.report)
          ? [message.envelope.report.reason]
          : [];

      const served = yield* Effect.forEach(
        [`{"_tag":"NotAdmitted","reason":"denied"}`, `{"_tag":"NotAdmitted"}`],
        (report) =>
          serve(postReport(wireReport(1, report))).pipe(
            Effect.map(({ status, messages }) => ({ status, reasons: messages.flatMap(reasonOf) })),
          ),
      );

      assert.deepStrictEqual(served, [
        { status: 204, reasons: ["denied"] },
        { status: 204, reasons: [undefined] },
      ]);
    }),
  );

  it.effect("refuses a known report with missing fields without asking the driver", () =>
    Effect.gen(function* () {
      const { status, messages } = yield* serve(postReport(wireReport(1, `{"_tag":"Admitted"}`)));

      assert.strictEqual(status, 400);
      assert.strictEqual(messages.length, 0);
    }),
  );

  it.effect("refuses a body that is not a report", () =>
    Effect.gen(function* () {
      for (const request of [post("/v1/reports", "not json"), postReport(`{"hello":"world"}`)]) {
        const { status, messages } = yield* serve(request);

        assert.strictEqual(status, 400);
        assert.strictEqual(messages.length, 0);
      }
    }),
  );

  it.effect("answers 503 while the driver cannot reach Postgres, so the Bot retries", () =>
    Effect.gen(function* () {
      const { status } = yield* serve(postReport(reportBody(joining)), "unavailable");

      assert.strictEqual(status, 503);
    }),
  );
});

describe("botSessionHttp recording parts", () => {
  const chunkHeaders = { "x-started-at": "2026-12-04T10:00:30.000Z", "x-duration-ms": "30000" };

  it.effect("stores an Audio Chunk with its timing and bytes", () =>
    Effect.gen(function* () {
      const { status, parts } = yield* serve(
        put("/v1/attempts/2/chunks/7", new Uint8Array([1, 2, 3]), chunkHeaders),
      );

      assert.strictEqual(status, 204);

      const [part] = parts.filter(RecordingPart.guards.AudioChunk);

      assert.isDefined(part);
      assert.strictEqual(part.attempt, 2);
      assert.strictEqual(part.seq, 7);
      assert.strictEqual(part.durationMs, 30_000);
      assert.strictEqual(DateTime.formatIso(part.startedAt), "2026-12-04T10:00:30.000Z");
      assert.deepStrictEqual([...part.bytes], [1, 2, 3]);
    }),
  );

  it.effect("stores a Speaker Timeline part sent as JSON lines", () =>
    Effect.gen(function* () {
      const lines = [
        { at: "2026-12-04T10:00:01.000Z", speaker: "Ana", speaking: true },
        { at: "2026-12-04T10:00:04.000Z", speaker: "Ana", speaking: false },
      ]
        .map((turn) => JSON.stringify(turn))
        .join("\n");

      const { status, parts } = yield* serve(put("/v1/attempts/1/speakers/0", `${lines}\n`));

      assert.strictEqual(status, 204);
      const [timeline] = parts.filter(RecordingPart.guards.SpeakerTimeline);

      assert.isDefined(timeline);
      assert.deepStrictEqual(
        timeline.turns.map((turn) => [turn.speaker, turn.speaking]),
        [
          ["Ana", true],
          ["Ana", false],
        ],
      );
    }),
  );

  it.effect("answers 409 to a part the driver refuses, so the Bot stops sending", () =>
    Effect.gen(function* () {
      const { status } = yield* serve(
        put("/v1/attempts/1/chunks/0", new Uint8Array([1]), chunkHeaders),
        "rejected",
      );

      assert.strictEqual(status, 409);
    }),
  );

  it.effect("answers 503 when the part could not be stored", () =>
    Effect.gen(function* () {
      const { status } = yield* serve(
        put("/v1/attempts/1/chunks/0", new Uint8Array([1]), chunkHeaders),
        "unavailable",
      );

      assert.strictEqual(status, 503);
    }),
  );

  it.effect("refuses a chunk without its timing headers or with a bad path", () =>
    Effect.gen(function* () {
      for (const request of [
        put("/v1/attempts/1/chunks/0", new Uint8Array([1])),
        put("/v1/attempts/0/chunks/0", new Uint8Array([1]), chunkHeaders),
        put("/v1/attempts/1/chunks/x", new Uint8Array([1]), chunkHeaders),
        put("/v1/attempts/1/speakers/0", "{not json}\n"),
      ]) {
        const { status, parts } = yield* serve(request);

        assert.strictEqual(status, 400, request.url);
        assert.strictEqual(parts.length, 0);
      }
    }),
  );

  it.effect("answers 404 and 405 outside the protocol", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* serve(post("/v2/reports", "{}"))).status, 404);
      assert.strictEqual(
        (yield* serve(new Request(`${ORIGIN}/v1/reports`, { method: "GET" }))).status,
        405,
      );
      assert.strictEqual((yield* serve(post("/v1/attempts/1/chunks/0", "x"))).status, 405);
    }),
  );
});
