import type { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Context, DateTime, Effect, Layer, Option, Ref, Semaphore } from "effect";

import { BotRunner } from "./bot-runner.ts";
import { BotSessionHost } from "./bot-session-host.ts";
import {
  BotCommand,
  BotSessionMessage,
  initialMemory,
  isEnded,
  step,
} from "./bot-session-machine.ts";
import type { DriverMemory, Step, StepInput } from "./bot-session-machine.ts";
import { botSessionTiming } from "./bot-session-timing.ts";
import { MeetingStore } from "./meeting.store.ts";
import type { BotSessionRecord, SessionChange } from "./meeting.store.ts";
import { BotSessionUnavailableError, RecordingPartRejectedError } from "./meetings.errors.ts";
import { RecordingArchive } from "./recording-archive.ts";
import type { RecordingPart } from "./recording-archive.ts";
import { RecordingStoppedPublisher } from "./recording-stopped.ts";

export interface BotSessionDriverApi {
  readonly receive: (message: BotSessionMessage) => Effect.Effect<void, BotSessionUnavailableError>;
  readonly acceptRecordingPart: (
    part: RecordingPart,
  ) => Effect.Effect<void, RecordingPartRejectedError | BotSessionUnavailableError>;
}

const addressOf = (message: BotSessionMessage): Option.Option<BotSessionId> =>
  BotSessionMessage.match(message, {
    Arm: ({ botSessionId }) => Option.some(botSessionId),
    Cancel: ({ botSessionId }) => Option.some(botSessionId),
    TranscriptionFinished: ({ botSessionId }) => Option.some(botSessionId),
    Wake: () => Option.none(),
    BotReported: () => Option.none(),
  });

const applyChange = (session: BotSessionRecord, change: SessionChange): BotSessionRecord => ({
  ...session,
  state: change.state,
  version: session.version + 1,
  attempt: change.attempt ?? session.attempt,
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
      const runner = yield* BotRunner;
      const archive = yield* RecordingArchive;
      const publisher = yield* RecordingStoppedPublisher;
      const loaded = yield* Ref.make(Option.none<BotSessionRecord>());
      const oneAtATime = yield* Semaphore.make(1);

      const load = Effect.fnUntraced(function* (id: BotSessionId) {
        const session = yield* store.loadBotSession(id);

        yield* Ref.set(loaded, session);

        return session;
      });

      const current = Effect.fnUntraced(function* (id: BotSessionId) {
        const kept = yield* Ref.get(loaded);

        return Option.exists(kept, (session) => session.id === id) ? kept : yield* load(id);
      });

      const unavailable = (botSessionId: BotSessionId, cause: string) =>
        new BotSessionUnavailableError({ botSessionId, cause });

      const commitOnce = Effect.fnUntraced(function* (input: StepInput) {
        const decided = step(input);

        if (Option.isNone(decided.change)) {
          return Option.some(decided);
        }

        const change = decided.change.value;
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
          return first.value;
        }

        const fresh = yield* load(input.session.id);

        if (Option.isNone(fresh)) {
          return yield* unavailable(input.session.id, "the Bot Session disappeared while deciding");
        }

        const second = yield* commitOnce({ ...input, session: fresh.value });

        if (Option.isNone(second)) {
          yield* Ref.set(loaded, Option.none());

          return yield* unavailable(
            input.session.id,
            "the Bot Session changed twice while deciding",
          );
        }

        return second.value;
      });

      const requestTranscription = (memory: DriverMemory, now: DateTime.Utc) =>
        publisher
          .publish({ botSessionId: memory.botSessionId })
          .pipe(
            Effect.catchTag("RecordingStoppedPublishError", (error) =>
              Effect.logWarning(
                "Transcription request not sent; asking again on the next wake",
                error,
              ).pipe(
                Effect.andThen(
                  host.saveMemory({ ...memory, transcriptionRequestedAt: Option.none() }),
                ),
                Effect.andThen(
                  host.wakeAt(Option.some(DateTime.addDuration(now, botSessionTiming.wakeEvery))),
                ),
              ),
            ),
          );

      const run = (memory: DriverMemory, now: DateTime.Utc) =>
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
        });

      const receive = Effect.fn("BotSessionDriver.receive")(function* (message: BotSessionMessage) {
        const now = yield* DateTime.now;
        const stored = yield* host.loadMemory;

        const memory = Option.orElse(stored, () =>
          Option.map(addressOf(message), (id) => initialMemory(id, now)),
        );

        if (Option.isNone(memory)) {
          return yield* Effect.logInfo("Bot Session message without driver memory ignored", {
            message: message._tag,
          });
        }

        const session = yield* current(memory.value.botSessionId);

        if (Option.isNone(session)) {
          yield* host.forget;

          return yield* Effect.logWarning("Bot Session to drive not found", {
            botSessionId: memory.value.botSessionId,
          });
        }

        const observation = yield* runner.observe;

        const decided = yield* decide({
          session: session.value,
          memory: memory.value,
          observed: { botRunning: observation.running, now },
          message,
        });

        const stateAfter = Option.match(decided.change, {
          onNone: () => session.value.state,
          onSome: (change) => change.state,
        });

        if (isEnded(stateAfter) && Option.isNone(decided.wakeAt)) {
          return yield* host.forget;
        }

        yield* host.saveMemory(decided.memory);
        yield* host.wakeAt(decided.wakeAt);
        yield* Effect.forEach(decided.commands, run(decided.memory, now), { discard: true });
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

      const acceptRecordingPart = Effect.fn("BotSessionDriver.acceptRecordingPart")(function* (
        part: RecordingPart,
      ) {
        const stored = yield* host.loadMemory;

        if (Option.isNone(stored)) {
          return yield* new RecordingPartRejectedError({
            attempt: part.attempt,
            reason: "session_ended",
          });
        }

        const { botSessionId, attempt } = stored.value;

        if (part.attempt > attempt) {
          return yield* new RecordingPartRejectedError({
            botSessionId,
            attempt: part.attempt,
            reason: "unknown_attempt",
          });
        }

        const session = yield* Ref.get(loaded);

        if (Option.exists(session, (kept) => kept.id === botSessionId && isEnded(kept.state))) {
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
