import {
  BotRunner,
  BotSessionDriver,
  BotSessionHost,
  BotSessionMailbox,
  BotSessionMessage,
  MeetingStore,
  PreJoinCheck,
  RecordingArchive,
  RecordingPart,
  RecordingStoppedPublisher,
} from "@meeting-assistant/core/meetings";
import type {
  BotSessionDriverApi,
  BotSessionUnavailableError,
  DriverMemory,
  PreJoinCheckApi,
  Recording,
  RecordingPartRejectedError,
} from "@meeting-assistant/core/meetings";
import { BOT_PROTOCOL_VERSION } from "@meeting-assistant/domain/meetings/bot-protocol";
import type { BotReport, SpeakerTurn } from "@meeting-assistant/domain/meetings/bot-protocol";
import type { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Context, DateTime, Effect, Layer, Option, Ref, Stream, SynchronizedRef } from "effect";

export interface RecordedChunk {
  readonly startedAt: DateTime.Utc;
  readonly durationMs: number;
}

export interface FakeBotSessionsApi {
  readonly report: (
    id: BotSessionId,
    report: BotReport,
  ) => Effect.Effect<void, BotSessionUnavailableError>;
  readonly alarm: (id: BotSessionId) => Effect.Effect<void, BotSessionUnavailableError>;
  readonly record: (
    id: BotSessionId,
    chunks: ReadonlyArray<RecordedChunk>,
    turns: ReadonlyArray<SpeakerTurn>,
  ) => Effect.Effect<void, BotSessionUnavailableError | RecordingPartRejectedError>;
  readonly transcriptionRequests: Effect.Effect<ReadonlyArray<BotSessionId>>;
  readonly connectPreJoinCheck: (check: PreJoinCheckApi) => Effect.Effect<void>;
}

export class FakeBotSessions extends Context.Service<FakeBotSessions, FakeBotSessionsApi>()(
  "meeting-assistant/api/testing/FakeBotSessions",
) {}

interface HostedSession {
  readonly driver: BotSessionDriverApi;
  readonly memory: Ref.Ref<Option.Option<DriverMemory>>;
  readonly nextReportSeq: Ref.Ref<number>;
}

const hostSession = (botSessionId: BotSessionId, preJoin: PreJoinCheckApi) =>
  Effect.gen(function* () {
    const memory = yield* Ref.make(Option.none<DriverMemory>());
    const running = yield* Ref.make(false);
    const nextReportSeq = yield* Ref.make(0);

    const driver = yield* BotSessionDriver.make.pipe(
      Effect.provideService(BotSessionHost, {
        botSessionId,
        loadMemory: Ref.get(memory),
        saveMemory: (saved) => Ref.set(memory, Option.some(saved)),
        wakeAt: () => Effect.void,
        forget: Ref.set(memory, Option.none()),
      }),
      Effect.provideService(BotRunner, {
        observe: Effect.map(Ref.get(running), (isRunning) => ({ running: isRunning })),
        start: () => Ref.set(running, true),
        stop: Ref.set(running, false),
        kill: Ref.set(running, false),
      }),
      Effect.provideService(PreJoinCheck, preJoin),
    );

    return { driver, memory, nextReportSeq } satisfies HostedSession;
  });

const recordingOf = (parts: ReadonlyArray<RecordingPart>): Recording => {
  const chunks = parts.flatMap((part) => (RecordingPart.guards.AudioChunk(part) ? [part] : []));

  return {
    chunks: chunks.map(({ attempt, seq, startedAt, durationMs }) => ({
      attempt,
      seq,
      startedAt,
      durationMs,
    })),
    speakerTimeline: parts.flatMap((part) =>
      RecordingPart.guards.SpeakerTimeline(part) ? part.turns : [],
    ),
    audio: Stream.fromIterable(chunks.map(({ bytes }) => bytes)),
  };
};

export const FakeBotSessionsLayer = Layer.effectContext(
  Effect.gen(function* () {
    const store = yield* MeetingStore;
    const hosted = yield* SynchronizedRef.make(new Map<BotSessionId, HostedSession>());
    const archived = yield* Ref.make(new Map<BotSessionId, ReadonlyArray<RecordingPart>>());
    const requested = yield* Ref.make<ReadonlyArray<BotSessionId>>([]);
    const connectedCheck = yield* Ref.make(Option.none<PreJoinCheckApi>());

    const preJoin = PreJoinCheck.of({
      check: (iCalUId) =>
        Ref.get(connectedCheck).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.die("FakeBotSessions ran a Pre-join check before one was connected"),
              onSome: (connected) => connected.check(iCalUId),
            }),
          ),
        ),
    });

    const publisher = RecordingStoppedPublisher.of({
      publish: ({ botSessionId }) => Ref.update(requested, (ids) => [...ids, botSessionId]),
    });

    const archive = RecordingArchive.of({
      put: (id, part) =>
        Ref.update(archived, (parts) => new Map(parts).set(id, [...(parts.get(id) ?? []), part])),
      read: (id) => Effect.map(Ref.get(archived), (parts) => recordingOf(parts.get(id) ?? [])),
      remove: (id) =>
        Ref.update(archived, (parts) => {
          const kept = new Map(parts);

          kept.delete(id);

          return kept;
        }),
    });

    const sessionOf = (id: BotSessionId) =>
      SynchronizedRef.modifyEffect(hosted, (sessions) => {
        const found = sessions.get(id);

        if (found !== undefined) {
          return Effect.succeed([found, sessions] as const);
        }

        return hostSession(id, preJoin).pipe(
          Effect.provideService(MeetingStore, store),
          Effect.provideService(RecordingArchive, archive),
          Effect.provideService(RecordingStoppedPublisher, publisher),
          Effect.map((session) => [session, new Map(sessions).set(id, session)] as const),
        );
      });

    const attemptOf = (session: HostedSession) =>
      Effect.map(Ref.get(session.memory), (memory) =>
        Option.match(memory, { onNone: () => 1, onSome: ({ attempt }) => attempt }),
      );

    const fake = FakeBotSessions.of({
      report: (id, report) =>
        Effect.gen(function* () {
          const session = yield* sessionOf(id);
          const seq = yield* Ref.getAndUpdate(session.nextReportSeq, (next) => next + 1);

          yield* session.driver.receive(
            BotSessionMessage.cases.BotReported.make({
              envelope: {
                protocol: BOT_PROTOCOL_VERSION,
                attempt: yield* attemptOf(session),
                seq,
                at: yield* DateTime.now,
                report,
              },
            }),
          );
        }),
      alarm: (id) =>
        Effect.flatMap(sessionOf(id), ({ driver }) =>
          Effect.asVoid(driver.receive(BotSessionMessage.cases.Wake.make({}))),
        ),
      record: (id, chunks, turns) =>
        Effect.gen(function* () {
          const session = yield* sessionOf(id);
          const attempt = yield* attemptOf(session);

          yield* Effect.forEach(
            chunks,
            ({ startedAt, durationMs }, seq) =>
              session.driver.acceptRecordingPart(
                RecordingPart.cases.AudioChunk.make({
                  attempt,
                  seq,
                  startedAt,
                  durationMs,
                  bytes: new Uint8Array([seq % 256]),
                }),
              ),
            { discard: true },
          );

          yield* session.driver.acceptRecordingPart(
            RecordingPart.cases.SpeakerTimeline.make({ attempt, seq: 0, turns }),
          );
        }),
      transcriptionRequests: Ref.get(requested),
      connectPreJoinCheck: (check) => Ref.set(connectedCheck, Option.some(check)),
    });

    const mailbox = BotSessionMailbox.of({
      send: (id, message) =>
        Effect.flatMap(sessionOf(id), ({ driver }) => Effect.asVoid(driver.receive(message))),
    });

    return Context.make(FakeBotSessions, fake).pipe(
      Context.add(BotSessionMailbox, mailbox),
      Context.add(RecordingArchive, archive),
    );
  }),
);
