import { BotSessionMessage, RecordingPart } from "@meeting-assistant/core/meetings";
import type { BotSessionDriverApi, Receipt } from "@meeting-assistant/core/meetings";
import {
  Attempt,
  AudioChunkHeaders,
  BotReport,
  BotReportEnvelope,
  RecordingPartPath,
  SpeakerTurn,
} from "@meeting-assistant/domain/meetings/bot-protocol";
import { Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import type { HttpServerError } from "effect/http/HttpServerError";

const RECEIPT_STATUS: Readonly<Record<Receipt, number>> = {
  accepted: 204,
  stale_attempt: 409,
  unknown_report: 202,
  unknown_session: 409,
};

const REPORTS_PATH = "/v1/reports";

const PART_PATH = /^\/v1\/attempts\/([^/]+)\/(chunks|speakers)\/([^/]+)$/u;

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const ReportHead = Schema.Struct({
  attempt: Attempt,
  seq: Count,
  report: Schema.Struct({ _tag: Schema.String }),
});

const SpeakerLine = Schema.fromJsonString(SpeakerTurn);

const answer = (status: number) => HttpServerResponse.empty({ status });

const badRequest = answer(400);

const isKnownReport = (tag: string): boolean => Object.hasOwn(BotReport.cases, tag);

const unknownReport = (body: Schema.Json): Effect.Effect<Option.Option<BotSessionMessage>> =>
  Schema.decodeUnknownEffect(ReportHead)(body).pipe(
    Effect.map(({ attempt, seq, report }) =>
      isKnownReport(report._tag)
        ? Option.none()
        : Option.some(
            BotSessionMessage.cases.UnknownReport.make({ attempt, seq, tag: report._tag }),
          ),
    ),
    Effect.catchTag("SchemaError", () => Effect.succeedNone),
  );

const toMessage = (body: Schema.Json): Effect.Effect<Option.Option<BotSessionMessage>> =>
  Schema.decodeUnknownEffect(BotReportEnvelope)(body).pipe(
    Effect.map((envelope) =>
      Option.some<BotSessionMessage>(BotSessionMessage.cases.BotReported.make({ envelope })),
    ),
    Effect.catchTag("SchemaError", () => unknownReport(body)),
  );

const audioChunkOf = (request: HttpServerRequest.HttpServerRequest, path: RecordingPartPath) =>
  Effect.gen(function* () {
    const headers = yield* Schema.decodeUnknownEffect(AudioChunkHeaders)(request.headers);
    const bytes = new Uint8Array(yield* request.arrayBuffer);

    return RecordingPart.cases.AudioChunk.make({ ...path, ...headers, bytes });
  });

const speakerTimelineOf = (request: HttpServerRequest.HttpServerRequest, path: RecordingPartPath) =>
  Effect.gen(function* () {
    const lines = (yield* request.text).split("\n").filter((line) => line.trim() !== "");
    const turns = yield* Effect.forEach(lines, (line) => Schema.decodeEffect(SpeakerLine)(line));

    return RecordingPart.cases.SpeakerTimeline.make({ ...path, turns });
  });

const recordingPartOf = (
  request: HttpServerRequest.HttpServerRequest,
  kind: string,
  path: RecordingPartPath,
): Effect.Effect<RecordingPart, HttpServerError | Schema.SchemaError> =>
  kind === "chunks" ? audioChunkOf(request, path) : speakerTimelineOf(request, path);

const report = (driver: BotSessionDriverApi, request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    const body = yield* request.json.pipe(Effect.option);

    if (Option.isNone(body)) {
      return badRequest;
    }

    const message = yield* toMessage(body.value);

    if (Option.isNone(message)) {
      return badRequest;
    }

    const receipt = yield* driver.receive(message.value);

    if (receipt === "unknown_report") {
      yield* Effect.logWarning("Bot sent a report kind this version does not know", {
        tag: BotSessionMessage.guards.UnknownReport(message.value) ? message.value.tag : null,
      });
    }

    return answer(RECEIPT_STATUS[receipt]);
  });

const recordingPart = (
  driver: BotSessionDriverApi,
  request: HttpServerRequest.HttpServerRequest,
  [, attempt, kind = "", seq]: RegExpExecArray,
) =>
  Effect.gen(function* () {
    const path = yield* Schema.decodeUnknownEffect(RecordingPartPath)({ attempt, seq }).pipe(
      Effect.option,
    );

    if (Option.isNone(path)) {
      return badRequest;
    }

    const part = yield* recordingPartOf(request, kind, path.value).pipe(Effect.option);

    if (Option.isNone(part)) {
      return badRequest;
    }

    return yield* driver.acceptRecordingPart(part.value).pipe(
      Effect.as(answer(204)),
      Effect.catchTag("RecordingPartRejectedError", (error) =>
        Effect.as(
          Effect.logInfo("Recording part refused", {
            reason: error.reason,
            attempt: error.attempt,
          }),
          answer(409),
        ),
      ),
    );
  });

export const botSessionHttp = (driver: BotSessionDriverApi) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const { pathname } = new URL(request.url, "http://bot-session.internal");

    if (pathname === REPORTS_PATH) {
      return request.method === "POST" ? yield* report(driver, request) : answer(405);
    }

    const part = PART_PATH.exec(pathname);

    if (part !== null) {
      return request.method === "PUT" ? yield* recordingPart(driver, request, part) : answer(405);
    }

    return answer(404);
  }).pipe(
    Effect.catchTag("BotSessionUnavailableError", (error) =>
      Effect.as(Effect.logWarning("Bot Session could not take the request", error), answer(503)),
    ),
  );
