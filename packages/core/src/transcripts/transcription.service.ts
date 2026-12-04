import type { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Context, DateTime, Duration, Effect, Layer, Option, Predicate, Schedule } from "effect";

import {
  MeetingStore,
  MeetingsService,
  RecordingArchive,
  TranscriptionOutcome,
} from "../meetings/index.ts";
import {
  attemptStartsMs,
  joinedDurationMs,
  sinceRecordingStart,
  toRecordingTime,
} from "./recording-time.ts";
import { nameSpeakers } from "./speaker-naming.ts";
import { SpeechToTextArchive } from "./speech-to-text-archive.ts";
import { SpeechToText } from "./speech-to-text.ts";
import type { SpeechToTextResult } from "./speech-to-text.ts";
import { TranscriptStore } from "./transcript.store.ts";
import { TranscriptionRetryableError } from "./transcripts.errors.ts";

const SPEECH_TO_TEXT_TIMEOUT = Duration.minutes(15);

const SPEECH_TO_TEXT_RETRIES = 2;

export interface TranscriptionServiceApi {
  readonly transcribe: (id: BotSessionId) => Effect.Effect<void, TranscriptionRetryableError>;
}

export class TranscriptionService extends Context.Service<
  TranscriptionService,
  TranscriptionServiceApi
>()("meeting-assistant/core/transcripts/TranscriptionService", {
  make: Effect.gen(function* () {
    const sessions = yield* MeetingStore;
    const recordings = yield* RecordingArchive;
    const meetings = yield* MeetingsService;
    const speechToText = yield* SpeechToText;
    const rawResults = yield* SpeechToTextArchive;
    const transcripts = yield* TranscriptStore;

    const transcriptionFailed = (
      reason: "empty_recording" | "transcription_failed",
      detail: string,
    ): TranscriptionOutcome =>
      TranscriptionOutcome.cases.TranscriptionFailed.make({ reason, detail });

    const transcribe = Effect.fn("TranscriptionService.transcribe")(
      function* (id: BotSessionId) {
        const session = yield* sessions.loadBotSession(id);

        if (Option.isNone(session)) {
          return yield* Effect.logWarning("No Bot Session to transcribe");
        }

        if (session.value.state === "cancelled") {
          return yield* recordings.remove(id);
        }

        if (session.value.state !== "processing") {
          return yield* Effect.logInfo("Bot Session is not waiting for a Transcript").pipe(
            Effect.annotateLogs({ state: session.value.state }),
          );
        }

        const recording = yield* recordings.read(id);
        const [firstChunk] = recording.chunks;

        if (firstChunk === undefined) {
          return yield* meetings.reportTranscription(
            id,
            transcriptionFailed("empty_recording", "The Recording has no Audio Chunks."),
          );
        }

        const heard = yield* speechToText
          .transcribe({
            contentType: "audio/ogg",
            durationMs: joinedDurationMs(recording.chunks),
            bytes: recording.audio,
          })
          .pipe(
            Effect.timeout(SPEECH_TO_TEXT_TIMEOUT),
            Effect.retry({
              schedule: Schedule.exponential(Duration.seconds(10)),
              times: SPEECH_TO_TEXT_RETRIES,
              while: (error) => Predicate.isTagged(error, "SpeechToTextError") && error.retryable,
            }),
            Effect.asSome,
            Effect.catchTag("SpeechToTextError", (error) =>
              Effect.gen(function* () {
                if (error.retryable) {
                  return yield* error;
                }

                yield* meetings.reportTranscription(
                  id,
                  transcriptionFailed(
                    "transcription_failed",
                    "Speech-to-text refused the Recording.",
                  ),
                );

                return Option.none<SpeechToTextResult>();
              }),
            ),
          );

        if (Option.isNone(heard)) {
          return;
        }

        yield* rawResults.put(id, heard.value.raw);

        const recordingStartedAt = Option.getOrElse(
          session.value.recordingStartedAt,
          () => firstChunk.startedAt,
        );

        const named = nameSpeakers({
          utterances: heard.value.utterances.map((utterance) => ({
            ...utterance,
            ...toRecordingTime(recordingStartedAt, recording.chunks, utterance),
          })),
          turns: recording.speakerTimeline.map((turn) => ({
            atMs: sinceRecordingStart(recordingStartedAt, turn.at),
            speaker: turn.speaker,
            speaking: turn.speaking,
          })),
          attemptStartsMs: attemptStartsMs(recordingStartedAt, recording.chunks),
        });

        yield* transcripts.replace({
          meetingId: session.value.meetingId,
          botSessionId: id,
          recordingStartedAt,
          speakers: named.speakers,
          segments: named.segments,
          createdAt: yield* DateTime.now,
        });

        yield* meetings.reportTranscription(id, TranscriptionOutcome.cases.Transcribed.make({}));
      },
      (effect, id) =>
        effect.pipe(
          Effect.mapError((cause) => new TranscriptionRetryableError({ botSessionId: id, cause })),
          Effect.annotateLogs({ botSessionId: id }),
        ),
    );

    return { transcribe };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
