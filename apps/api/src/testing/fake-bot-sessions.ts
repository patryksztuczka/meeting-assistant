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
import { BotReport } from "@meeting-assistant/domain/meetings/bot-protocol";
import type { SpeakerTurn } from "@meeting-assistant/domain/meetings/bot-protocol";
import type { BotSessionId, MeetingLink } from "@meeting-assistant/domain/meetings/meeting";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Ref,
  Stream,
  SynchronizedRef,
} from "effect";

export interface RecordedChunk {
  readonly startedAt: DateTime.Utc;
  readonly durationMs: number;
}

export interface BotStart {
  readonly at: DateTime.Utc;
  readonly botSessionId: BotSessionId;
  readonly link: MeetingLink;
  readonly notetakerName: string;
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
  readonly fireDueAlarms: Effect.Effect<number>;
  readonly botStarts: Effect.Effect<ReadonlyArray<BotStart>>;
  readonly waitInLobbies: Effect.Effect<void, BotSessionUnavailableError>;
}

export class FakeBotSessions extends Context.Service<FakeBotSessions, FakeBotSessionsApi>()(
  "meeting-assistant/api/testing/FakeBotSessions",
) {}

interface HostedSession {
  readonly driver: BotSessionDriverApi;
  readonly memory: Ref.Ref<Option.Option<DriverMemory>>;
  readonly alarm: Ref.Ref<Option.Option<DateTime.Utc>>;
  readonly running: Ref.Ref<boolean>;
  readonly lobbyAttempt: Ref.Ref<Option.Option<number>>;
  readonly nextReportSeq: Ref.Ref<number>;
}

const RETRY_ALARM_AFTER = Duration.seconds(15);

const hostSession = (
  botSessionId: BotSessionId,
  preJoin: PreJoinCheckApi,
  starts: Ref.Ref<ReadonlyArray<BotStart>>,
) =>
  Effect.gen(function* () {
    const memory = yield* Ref.make(Option.none<DriverMemory>());
    const alarm = yield* Ref.make(Option.none<DateTime.Utc>());
    const running = yield* Ref.make(false);
    const nextReportSeq = yield* Ref.make(0);
    const lobbyAttempt = yield* Ref.make(Option.none<number>());

    const driver = yield* BotSessionDriver.make.pipe(
      Effect.provideService(BotSessionHost, {
        botSessionId,
        loadMemory: Ref.get(memory),
        saveMemory: (saved) => Ref.set(memory, Option.some(saved)),
        wakeAt: (at) => Ref.set(alarm, at),
        forget: Effect.andThen(Ref.set(memory, Option.none()), Ref.set(alarm, Option.none())),
      }),
      Effect.provideService(BotRunner, {
        observe: Effect.map(Ref.get(running), (isRunning) => ({ running: isRunning })),
        start: (launch) =>
          Effect.gen(function* () {
            const at = yield* DateTime.now;

            yield* Ref.update(starts, (earlier) => [
              ...earlier,
              {
                at,
                botSessionId,
                link: launch.meetingLink,
                notetakerName: launch.notetakerName,
              },
            ]);
            yield* Ref.set(running, true);
          }),
        stop: Ref.set(running, false),
        kill: Ref.set(running, false),
      }),
      Effect.provideService(PreJoinCheck, preJoin),
    );

    return {
      driver,
      memory,
      alarm,
      running,
      lobbyAttempt,
      nextReportSeq,
    } satisfies HostedSession;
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
    const starts = yield* Ref.make<ReadonlyArray<BotStart>>([]);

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

        return hostSession(id, preJoin, starts).pipe(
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

    const fireAlarm = (session: HostedSession) =>
      Effect.gen(function* () {
        yield* Ref.set(session.alarm, Option.none());

        yield* session.driver
          .receive(BotSessionMessage.cases.Wake.make({}))
          .pipe(
            Effect.catchTag("BotSessionUnavailableError", () =>
              Effect.flatMap(DateTime.now, (now) =>
                Ref.set(session.alarm, Option.some(DateTime.addDuration(now, RETRY_ALARM_AFTER))),
              ),
            ),
          );
      });

    const dueSessions = Effect.gen(function* () {
      const now = yield* DateTime.now;
      const sessions = [...(yield* SynchronizedRef.get(hosted)).values()];

      const alarms = yield* Effect.forEach(sessions, (session) =>
        Effect.map(Ref.get(session.alarm), (alarm) => ({ session, alarm })),
      );

      return alarms.flatMap(({ session, alarm }) =>
        Option.exists(alarm, (at) => DateTime.isLessThanOrEqualTo(at, now)) ? [session] : [],
      );
    });

    const fireDueAlarms = Effect.gen(function* () {
      const due = yield* dueSessions;

      yield* Effect.forEach(due, fireAlarm, { discard: true });

      return due.length;
    });

    const reportTo = (session: HostedSession, report: BotReport) =>
      Effect.gen(function* () {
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
      });

    const waitInLobby = (session: HostedSession) =>
      Effect.gen(function* () {
        if (!(yield* Ref.get(session.running))) return;

        const attempt = yield* attemptOf(session);
        const waiting = Option.contains(yield* Ref.get(session.lobbyAttempt), attempt);

        yield* Ref.set(session.lobbyAttempt, Option.some(attempt));
        yield* reportTo(
          session,
          waiting
            ? BotReport.cases.Heartbeat.make({ participants: 1, lastChunkSeq: null })
            : BotReport.cases.InLobby.make({}),
        );
      });

    const waitInLobbies = Effect.gen(function* () {
      const sessions = [...(yield* SynchronizedRef.get(hosted)).values()];

      yield* Effect.forEach(sessions, waitInLobby, { discard: true });
    });

    const fake = FakeBotSessions.of({
      report: (id, report) => Effect.flatMap(sessionOf(id), (session) => reportTo(session, report)),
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
      fireDueAlarms,
      botStarts: Ref.get(starts),
      waitInLobbies,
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
