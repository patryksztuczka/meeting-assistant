import {
  AudioChunkHeaders,
  BOT_PROTOCOL_VERSION,
  BotReport,
  BotReportEnvelope,
  SpeakerTurn,
} from "@meeting-assistant/domain/meetings/bot-protocol";
import {
  Context,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Queue,
  Ref,
  Schedule,
  Schema,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { HttpClientResponse } from "effect/http";

import { DeliveryFailedError, StaleAttemptError } from "./bot.errors.ts";

const REQUEST_TIMEOUT = Duration.seconds(30);

const RETRY_FIRST_DELAY = Duration.millis(500);

const RETRY_LONGEST_DELAY = Duration.seconds(15);

export type Delivery = "delivered" | "retry" | "stale" | "rejected";

export const deliveryOf = (status: number): Delivery => {
  if (status >= 200 && status < 300) return "delivered";

  if (status === 409) return "stale";

  if (status >= 500 || status === 408 || status === 429) return "retry";

  return "rejected";
};

export interface ReporterSettings {
  readonly reportOrigin: string;
  readonly attempt: number;
  readonly heartbeatEvery: Duration.Duration;
}

export interface AudioChunkUpload {
  readonly seq: number;
  readonly startedAt: DateTime.Utc;
  readonly durationMs: number;
  readonly bytes: Uint8Array;
}

export interface SessionReporterApi {
  readonly report: (report: BotReport) => Effect.Effect<void>;
  readonly finish: (report: BotReport) => Effect.Effect<void>;
  readonly uploadChunk: (chunk: AudioChunkUpload) => Effect.Effect<void, StaleAttemptError>;
  readonly uploadSpeakers: (
    turns: ReadonlyArray<SpeakerTurn>,
  ) => Effect.Effect<void, StaleAttemptError>;
  readonly noteParticipants: (count: number) => Effect.Effect<void>;
  readonly stale: Effect.Effect<StaleAttemptError>;
}

interface Outgoing {
  readonly envelope: BotReportEnvelope;
  readonly settled: Deferred.Deferred<void>;
}

const retrySchedule = Schedule.min([
  Schedule.exponential(RETRY_FIRST_DELAY),
  Schedule.spaced(RETRY_LONGEST_DELAY),
]);

const encodeTurn = Schema.encodeEffect(Schema.fromJsonString(SpeakerTurn));

const make = (settings: ReporterSettings) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const outgoing = yield* Queue.unbounded<Outgoing>();
    const nextReportSeq = yield* Ref.make(0);
    const nextSpeakersSeq = yield* Ref.make(0);
    const lastQueued = yield* Ref.make(Option.none<Deferred.Deferred<void>>());
    const participants = yield* Ref.make(0);
    const lastChunkSeq = yield* Ref.make<number | null>(null);
    const finished = yield* Ref.make(false);
    const staleSignal = yield* Deferred.make<StaleAttemptError>();

    const url = (path: string) => new URL(path, settings.reportOrigin);

    const settle = (response: HttpClientResponse.HttpClientResponse, target: string) =>
      Effect.gen(function* () {
        yield* Effect.ignore(response.arrayBuffer);
        const delivery = deliveryOf(response.status);

        if (delivery === "delivered") return;

        if (delivery === "rejected") {
          yield* Effect.logError("Bot request rejected", { target, status: response.status });

          return;
        }

        if (delivery === "stale") {
          const error = new StaleAttemptError({ attempt: settings.attempt });
          yield* Deferred.succeed(staleSignal, error);

          return yield* error;
        }

        return yield* new DeliveryFailedError({ target, status: response.status, cause: null });
      });

    const deliver = (target: string, request: HttpClientRequest.HttpClientRequest) =>
      client.execute(request).pipe(
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.mapError((cause) => new DeliveryFailedError({ target, status: null, cause })),
        Effect.flatMap((response) => settle(response, target)),
        Effect.tapError((error) =>
          Predicate.isTagged(error, "DeliveryFailedError")
            ? Effect.logWarning("Bot request failed, retrying", {
                target,
                status: error.status,
              })
            : Effect.void,
        ),
        Effect.retry({ schedule: retrySchedule, while: Predicate.isTagged("DeliveryFailedError") }),
        Effect.catchTag("DeliveryFailedError", (error) => Effect.die(error)),
      );

    const send = (envelope: BotReportEnvelope) =>
      HttpClientRequest.post(url("/v1/reports")).pipe(
        HttpClientRequest.schemaBodyJson(BotReportEnvelope)(envelope),
        Effect.orDie,
        Effect.flatMap((request) => deliver(`report ${envelope.report._tag}`, request)),
      );

    yield* Queue.take(outgoing).pipe(
      Effect.flatMap(({ envelope, settled }) =>
        Effect.gen(function* () {
          if (!(yield* Deferred.isDone(staleSignal))) {
            yield* send(envelope).pipe(Effect.catchTag("StaleAttemptError", () => Effect.void));
          }

          yield* Deferred.succeed(settled, undefined);
        }),
      ),
      Effect.forever,
      Effect.forkScoped,
    );

    const enqueue = Effect.fn("SessionReporter.enqueue")(function* (report: BotReport) {
      const seq = yield* Ref.getAndUpdate(nextReportSeq, (seq) => seq + 1);
      const at = yield* DateTime.now;
      const settled = yield* Deferred.make<void>();

      const envelope: BotReportEnvelope = {
        protocol: BOT_PROTOCOL_VERSION,
        attempt: settings.attempt,
        seq,
        at,
        report,
      };

      yield* Ref.set(lastQueued, Option.some(settled));
      yield* Queue.offer(outgoing, { envelope, settled });
    });

    yield* Effect.gen(function* () {
      yield* Effect.sleep(settings.heartbeatEvery);
      const backlog = yield* Queue.size(outgoing);

      if (backlog > 0 || (yield* Ref.get(finished))) return;
      yield* enqueue(
        BotReport.cases.Heartbeat.make({
          participants: yield* Ref.get(participants),
          lastChunkSeq: yield* Ref.get(lastChunkSeq),
        }),
      );
    }).pipe(Effect.forever, Effect.forkScoped);

    const report = Effect.fn("SessionReporter.report")(function* (report: BotReport) {
      if (yield* Ref.get(finished)) return;
      yield* enqueue(report);
    });

    const finish = Effect.fn("SessionReporter.finish")(function* (report: BotReport) {
      if (!(yield* Ref.getAndSet(finished, true))) yield* enqueue(report);
      const settled = yield* Ref.get(lastQueued);

      if (Option.isSome(settled)) yield* Deferred.await(settled.value);
    });

    const uploadChunk = Effect.fn("SessionReporter.uploadChunk")(function* (
      chunk: AudioChunkUpload,
    ) {
      const headers = yield* Schema.encodeEffect(AudioChunkHeaders)({
        startedAt: chunk.startedAt,
        durationMs: chunk.durationMs,
      }).pipe(Effect.orDie);

      const request = HttpClientRequest.put(
        url(`/v1/attempts/${settings.attempt}/chunks/${chunk.seq}`),
      ).pipe(
        HttpClientRequest.setHeaders(headers),
        HttpClientRequest.bodyUint8Array(chunk.bytes, "audio/ogg"),
      );

      yield* deliver(`audio chunk ${chunk.seq}`, request);
      yield* Ref.set(lastChunkSeq, chunk.seq);
    });

    const uploadSpeakers = Effect.fn("SessionReporter.uploadSpeakers")(function* (
      turns: ReadonlyArray<SpeakerTurn>,
    ) {
      if (turns.length === 0) return;
      const lines = yield* Effect.forEach(turns, (turn) => encodeTurn(turn)).pipe(Effect.orDie);
      const seq = yield* Ref.getAndUpdate(nextSpeakersSeq, (seq) => seq + 1);

      const request = HttpClientRequest.put(
        url(`/v1/attempts/${settings.attempt}/speakers/${seq}`),
      ).pipe(HttpClientRequest.bodyText(`${lines.join("\n")}\n`, "application/x-ndjson"));

      yield* deliver(`speaker timeline ${seq}`, request);
    });

    const noteParticipants = (count: number) => Ref.set(participants, Math.max(0, count));

    return {
      report,
      finish,
      uploadChunk,
      uploadSpeakers,
      noteParticipants,
      stale: Deferred.await(staleSignal),
    } satisfies SessionReporterApi;
  });

export class SessionReporter extends Context.Service<SessionReporter, SessionReporterApi>()(
  "meeting-assistant/bot/SessionReporter",
) {
  static readonly layer = (settings: ReporterSettings) => Layer.effect(this, make(settings));
}
