import { Context, DateTime, Effect, Layer, Option, Ref, Semaphore } from "effect";

import { BotRunner } from "./bot-runner.ts";
import { BotSessionHost } from "./bot-session-host.ts";
import { BotCommand, BotSessionMessage, isEnded, memoryFor, step } from "./bot-session-machine.ts";
import type { CheckOutcome, Receipt } from "./bot-session-machine.ts";
import type { DriverMemory, Step, StepInput } from "./bot-session-machine.ts";
import { botSessionTiming } from "./bot-session-timing.ts";
import { MeetingStore } from "./meeting.store.ts";
import type { BotSessionRecord, SessionChange } from "./meeting.store.ts";
import { BotSessionUnavailableError, RecordingPartRejectedError } from "./meetings.errors.ts";
import { PreJoinCheck } from "./pre-join-check.ts";
import { RecordingArchive } from "./recording-archive.ts";
import type { RecordingPart } from "./recording-archive.ts";
import { RecordingStoppedPublisher } from "./recording-stopped.ts";

export interface BotSessionDriverApi {
  readonly receive: (
    message: BotSessionMessage,
  ) => Effect.Effect<Receipt, BotSessionUnavailableError>;
  readonly acceptRecordingPart: (
    part: RecordingPart,
  ) => Effect.Effect<void, RecordingPartRejectedError | BotSessionUnavailableError>;
}

const applyChange = (session: BotSessionRecord, change: SessionChange): BotSessionRecord => ({
  ...session,
  state: change.state,
  version: session.version + 1,
  attempt: change.attempt ?? session.attempt,
  scheduledFor: change.scheduledFor ?? session.scheduledFor,
  link: change.link ?? session.link,
  notetakerName: change.notetakerName ?? session.notetakerName,
  chatMessage: change.chatMessage ?? session.chatMessage,
  recordingStartedAt: Option.orElse(
    Option.fromUndefinedOr(change.recordingStartedAt),
    () => session.recordingStartedAt,
  ),
  recordingEndedAt: Option.orElse(
    Option.fromUndefinedOr(change.recordingEndedAt),
    () => session.recordingEndedAt,
  ),
  endedAt: Option.orElse(Option.fromUndefinedOr(change.endedAt), () => session.endedAt),
});

export class BotSessionDriver extends Context.Service<BotSessionDriver, BotSessionDriverApi>()(
  "meeting-assistant/core/meetings/BotSessionDriver",
  {
    make: Effect.gen(function* () {
      const store = yield* MeetingStore;
      const host = yield* BotSessionHost;
      const { botSessionId } = host;
      const runner = yield* BotRunner;
      const archive = yield* RecordingArchive;
      const publisher = yield* RecordingStoppedPublisher;
      const preJoin = yield* PreJoinCheck;
      const loaded = yield* Ref.make(Option.none<BotSessionRecord>());
      const oneAtATime = yield* Semaphore.make(1);

      const load = Effect.gen(function* () {
        const session = yield* store.loadBotSession(botSessionId);

        yield* Ref.set(loaded, session);

        return session;
      });

      const current = Effect.gen(function* () {
        const kept = yield* Ref.get(loaded);

        return Option.isSome(kept) ? kept : yield* load;
      });

      const unavailable = (cause: string) =>
        new BotSessionUnavailableError({ botSessionId, cause });

      const wakeSoon = (now: DateTime.Utc) =>
        host.wakeAt(Option.some(DateTime.addDuration(now, botSessionTiming.wakeEvery)));

      const commitOnce = Effect.fnUntraced(function* (input: StepInput) {
        const decided = step(input);

        if (Option.isNone(decided.change)) {
          return Option.some(decided);
        }

        const change = decided.change.value;

        yield* wakeSoon(input.observed.now);

        const result = yield* store.commitChange(input.session.id, input.session.version, change);

        if (result === "stale") {
          return Option.none<Step>();
        }

        yield* Ref.set(loaded, Option.some(applyChange(input.session, change)));

        return Option.some(decided);
      });

      const decide = Effect.fnUntraced(function* (input: StepInput) {
        const first = yield* commitOnce(input);

        if (Option.isSome(first)) {
          return first;
        }

        const fresh = yield* load;

        if (Option.isNone(fresh)) {
          return Option.none<Step>();
        }

        const second = yield* commitOnce({ ...input, session: fresh.value });

        if (Option.isNone(second)) {
          yield* Ref.set(loaded, Option.none());

          return yield* unavailable("the Bot Session changed twice while deciding");
        }

        return second;
      });

      const vanished = Effect.gen(function* () {
        const leftover = yield* runner.observe;

        if (leftover.running) {
          yield* runner.kill;
        }

        yield* host.forget;
        yield* Ref.set(loaded, Option.none());
        yield* Effect.logWarning("Bot Session to drive not found", { botSessionId });

        return "unknown_session" as const;
      });

      const requestTranscription = (memory: DriverMemory, now: DateTime.Utc) =>
        publisher
          .publish({ botSessionId })
          .pipe(
            Effect.catchTag("RecordingStoppedPublishError", (error) =>
              Effect.logWarning(
                "Transcription request not sent; asking again on the next wake",
                error,
              ).pipe(
                Effect.andThen(
                  host.saveMemory({ ...memory, transcriptionRequestedAt: Option.none() }),
                ),
                Effect.andThen(wakeSoon(now)),
              ),
            ),
          );

      const askCalendar = (session: BotSessionRecord): Effect.Effect<CheckOutcome> =>
        Option.match(session.target, {
          onNone: () => Effect.succeed("unavailable" as const),
          onSome: ({ iCalUId }) =>
            preJoin.check(iCalUId).pipe(
              Effect.timeout(botSessionTiming.preJoinCheckWithin),
              Effect.as("checked" as const),
              Effect.catch((error) =>
                Effect.as(
                  Effect.logWarning("Pre-join check failed; the Bot joins the stored Meeting", {
                    botSessionId,
                    error,
                  }),
                  "unavailable" as const,
                ),
              ),
            ),
        });

      const handle = (
        message: BotSessionMessage,
      ): Effect.Effect<Receipt, BotSessionUnavailableError> =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const session = yield* BotSessionMessage.guards.Wake(message) ? load : current;

          if (Option.isNone(session)) {
            return yield* vanished;
          }

          const kept = yield* host.loadMemory;
          const observation = yield* runner.observe;

          const decision = yield* decide({
            session: session.value,
            memory: memoryFor(kept, session.value, now),
            observed: { botRunning: observation.running, now },
            message,
          });

          if (Option.isNone(decision)) {
            return yield* vanished;
          }

          const decided = decision.value;

          const stateAfter = Option.match(decided.change, {
            onNone: () => session.value.state,
            onSome: (change) => change.state,
          });

          if (isEnded(stateAfter) && Option.isNone(decided.wakeAt)) {
            yield* host.forget;

            return decided.receipt;
          }

          yield* host.saveMemory(decided.memory);
          yield* host.wakeAt(decided.wakeAt);
          yield* Effect.forEach(decided.commands, run(session.value, decided.memory, now), {
            discard: true,
          });

          return decided.receipt;
        });

      const checkCalendar = (session: BotSessionRecord, scheduledFor: DateTime.Utc) =>
        Effect.gen(function* () {
          const outcome = yield* askCalendar(session);

          yield* Ref.set(loaded, Option.none());
          yield* handle(BotSessionMessage.cases.CalendarChecked.make({ scheduledFor, outcome }));
        });

      const run = (session: BotSessionRecord, memory: DriverMemory, now: DateTime.Utc) =>
        BotCommand.match({
          StartBot: ({ launch }) =>
            runner
              .start(launch)
              .pipe(
                Effect.catchTag("BotStartError", (error) =>
                  Effect.logWarning("Bot did not start; the next wake counts it as lost", error),
                ),
              ),
          StopBot: () => runner.stop,
          KillBot: () => runner.kill,
          RequestTranscription: () => requestTranscription(memory, now),
          CheckCalendar: ({ scheduledFor }) => checkCalendar(session, scheduledFor),
        });

      const receive = Effect.fn("BotSessionDriver.receive")(function* (message: BotSessionMessage) {
        return yield* handle(message);
      }, oneAtATime.withPermits(1));

      const touch = (attempt: number) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const latest = yield* host.loadMemory;
          const current = Option.filter(latest, (memory) => memory.attempt === attempt);

          if (Option.isSome(current)) {
            yield* host.saveMemory({ ...current.value, lastReportAt: Option.some(now) });
          }
        }).pipe(oneAtATime.withPermits(1));

      const currentAttempt = Effect.gen(function* () {
        const kept = yield* host.loadMemory;

        if (Option.isSome(kept)) {
          return Option.some(kept.value.attempt);
        }

        const session = yield* current;

        return Option.map(
          Option.filter(session, (active) => !isEnded(active.state)),
          (active) => active.attempt,
        );
      });

      const acceptRecordingPart = Effect.fn("BotSessionDriver.acceptRecordingPart")(function* (
        part: RecordingPart,
      ) {
        const attempt = yield* currentAttempt;

        if (Option.isNone(attempt)) {
          return yield* new RecordingPartRejectedError({
            botSessionId,
            attempt: part.attempt,
            reason: "session_ended",
          });
        }

        if (part.attempt > attempt.value) {
          return yield* new RecordingPartRejectedError({
            botSessionId,
            attempt: part.attempt,
            reason: "unknown_attempt",
          });
        }

        const session = yield* Ref.get(loaded);

        if (Option.exists(session, (kept) => isEnded(kept.state))) {
          return yield* new RecordingPartRejectedError({
            botSessionId,
            attempt: part.attempt,
            reason: "session_ended",
          });
        }

        yield* archive
          .put(botSessionId, part)
          .pipe(
            Effect.mapError(
              (error) => new BotSessionUnavailableError({ botSessionId, cause: error }),
            ),
          );
        yield* touch(part.attempt);
      });

      return { receive, acceptRecordingPart };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make);
}
