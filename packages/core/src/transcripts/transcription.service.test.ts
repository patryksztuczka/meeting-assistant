import { assert, describe, it } from "@effect/vitest";
import { BotSessionId, MeetingId, MeetingLink } from "@meeting-assistant/domain/meetings/meeting";
import type { BotSessionState } from "@meeting-assistant/domain/meetings/meeting";
import { TranscriptId } from "@meeting-assistant/domain/transcripts/transcript";
import { DateTime, Duration, Effect, Fiber, Layer, Option, Ref, Stream } from "effect";
import { TestClock } from "effect/testing";

import {
  BotSessionUnavailableError,
  MeetingStore,
  MeetingsService,
  RecordingArchive,
  RecordingReadError,
  TranscriptionOutcome,
} from "../meetings/index.ts";
import type { AudioChunk, BotSessionRecord, Recording } from "../meetings/index.ts";
import { defaultOrganizationPolicy } from "../organization/index.ts";
import { SpeechToTextArchive } from "./speech-to-text-archive.ts";
import { SpeechToText } from "./speech-to-text.ts";
import type { SpeechToTextAudio, SpeechToTextResult } from "./speech-to-text.ts";
import { TranscriptStore } from "./transcript.store.ts";
import type { NewTranscript } from "./transcript.store.ts";
import { TranscriptionService } from "./transcription.service.ts";
import { SpeechToTextError } from "./transcripts.errors.ts";

const botSessionId = BotSessionId.make("6c1f3a52-2b4e-4d7a-9f0e-1a2b3c4d5e6f");

const meetingId = MeetingId.make("0b7e1d2c-3a4f-4b5c-8d6e-7f8091a2b3c4");

const transcriptId = TranscriptId.make("9d8c7b6a-5f4e-4d3c-8b2a-190807060504");

const at = (time: string) => DateTime.makeUnsafe(`2026-12-04T${time}Z`);

const session = (state: BotSessionState): BotSessionRecord => ({
  id: botSessionId,
  meetingId,
  state,
  version: 4,
  attempt: 2,
  link: MeetingLink.make("https://meet.google.com/abc-defg-hij"),
  notetakerName: "Alice's Notetaker",
  chatMessage: "",
  rules: {
    lobbyTimeout: Duration.minutes(10),
    leaveRules: defaultOrganizationPolicy.leaveRules,
  },
  meetingEndsAt: Option.none(),
  scheduledFor: at("09:59:00.000"),
  recordingStartedAt: Option.some(at("10:00:00.000")),
  recordingEndedAt: Option.some(at("10:02:30.000")),
  endedAt: Option.none(),
  createdAt: at("09:58:00.000"),
});

const chunk = (
  attempt: number,
  seq: number,
  startedAt: string,
  durationMs: number,
): AudioChunk => ({
  attempt,
  seq,
  startedAt: at(startedAt),
  durationMs,
});

const rejoinedRecording: Recording = {
  chunks: [
    chunk(1, 0, "10:00:00.000", 30_000),
    chunk(1, 1, "10:00:30.000", 20_000),
    chunk(2, 0, "10:02:00.000", 30_000),
  ],
  speakerTimeline: [
    { at: at("10:00:01.000"), speaker: "Alice", speaking: true },
    { at: at("10:00:20.000"), speaker: "Alice", speaking: false },
    { at: at("10:00:25.000"), speaker: "Bob", speaking: true },
    { at: at("10:02:05.000"), speaker: "Alice", speaking: true },
    { at: at("10:02:15.000"), speaker: "Alice", speaking: false },
  ],
  audio: Stream.make(new Uint8Array([1, 2]), new Uint8Array([3])),
};

const emptyRecording: Recording = {
  chunks: [],
  speakerTimeline: [],
  audio: Stream.empty,
};

const heard: SpeechToTextResult = {
  utterances: [
    { startMs: 1_000, endMs: 19_000, text: "Welcome everyone.", speakerLabel: Option.some("A") },
    { startMs: 26_000, endMs: 40_000, text: "Thanks, Alice.", speakerLabel: Option.some("B") },
    { startMs: 55_000, endMs: 64_000, text: "I'm back.", speakerLabel: Option.some("A") },
  ],
  raw: { provider: "scripted", utterances: 3 },
};

const expectedSegments = [
  { speaker: "Alice", startMs: 1_000, endMs: 19_000, text: "Welcome everyone." },
  { speaker: "Bob", startMs: 26_000, endMs: 40_000, text: "Thanks, Alice." },
  { speaker: "Alice", startMs: 125_000, endMs: 134_000, text: "I'm back." },
];

interface Observed {
  readonly transcripts: Ref.Ref<ReadonlyArray<NewTranscript>>;
  readonly outcomes: Ref.Ref<ReadonlyArray<TranscriptionOutcome>>;
  readonly archived: Ref.Ref<ReadonlyArray<unknown>>;
  readonly heardAudio: Ref.Ref<ReadonlyArray<Omit<SpeechToTextAudio, "bytes">>>;
  readonly removed: Ref.Ref<ReadonlyArray<BotSessionId>>;
}

interface Scenario {
  readonly state?: BotSessionState | undefined;
  readonly recording?: Effect.Effect<Recording, RecordingReadError>;
  readonly speechToText?: (attempt: number) => Effect.Effect<SpeechToTextResult, SpeechToTextError>;
  readonly report?: Effect.Effect<void, BotSessionUnavailableError>;
}

const append =
  <A>(ref: Ref.Ref<ReadonlyArray<A>>) =>
  (value: A) =>
    Ref.update(ref, (values) => [...values, value]);

const transcribeIn = <E>(
  scenario: Scenario,
  run: (observed: Observed) => Effect.Effect<void, E, TranscriptionService>,
) =>
  Effect.gen(function* () {
    const observed: Observed = {
      transcripts: yield* Ref.make<ReadonlyArray<NewTranscript>>([]),
      outcomes: yield* Ref.make<ReadonlyArray<TranscriptionOutcome>>([]),
      archived: yield* Ref.make<ReadonlyArray<unknown>>([]),
      heardAudio: yield* Ref.make<ReadonlyArray<Omit<SpeechToTextAudio, "bytes">>>([]),
      removed: yield* Ref.make<ReadonlyArray<BotSessionId>>([]),
    };

    const attempts = yield* Ref.make(0);

    const ports = Layer.mergeAll(
      Layer.mock(MeetingStore)({
        loadBotSession: () =>
          Effect.succeed(
            scenario.state === undefined ? Option.none() : Option.some(session(scenario.state)),
          ),
      }),
      Layer.mock(RecordingArchive)({
        read: () => scenario.recording ?? Effect.succeed(rejoinedRecording),
        remove: (id) => append(observed.removed)(id),
      }),
      Layer.mock(SpeechToText)({
        transcribe: ({ contentType, durationMs, bytes }) =>
          Effect.gen(function* () {
            yield* Stream.runDrain(bytes).pipe(Effect.orDie);
            yield* append(observed.heardAudio)({ contentType, durationMs });
            const attempt = yield* Ref.updateAndGet(attempts, (count) => count + 1);

            return yield* scenario.speechToText?.(attempt) ?? Effect.succeed(heard);
          }),
      }),
      Layer.mock(SpeechToTextArchive)({
        put: (_, raw) => append(observed.archived)(raw),
      }),
      Layer.mock(TranscriptStore)({
        replace: (transcript) =>
          append(observed.transcripts)(transcript).pipe(Effect.as(transcriptId)),
      }),
      Layer.mock(MeetingsService)({
        reportTranscription: (_, outcome) =>
          (scenario.report ?? Effect.void).pipe(Effect.andThen(append(observed.outcomes)(outcome))),
      }),
    );

    yield* TestClock.setTime(Date.parse("2026-12-04T11:00:00.000Z"));
    yield* run(observed).pipe(
      Effect.provide(TranscriptionService.layer.pipe(Layer.provide(ports))),
    );
  });

const reasonOf = TranscriptionOutcome.match({
  Transcribed: () => "transcribed",
  TranscriptionFailed: (failed) => failed.reason,
});

const segmentsOf = (transcript: NewTranscript | undefined) =>
  transcript?.segments.map(({ speaker, startMs, endMs, text }) => ({
    speaker,
    startMs,
    endMs,
    text,
  }));

const transcribe = Effect.gen(function* () {
  const transcription = yield* TranscriptionService;

  return yield* transcription.transcribe(botSessionId);
});

describe("TranscriptionService", () => {
  it.effect("turns a Recording with a rejoin into a Transcript with named Speakers", () =>
    transcribeIn({ state: "processing" }, (observed) =>
      Effect.gen(function* () {
        yield* transcribe;

        const [transcript] = yield* Ref.get(observed.transcripts);
        assert.strictEqual(transcript?.botSessionId, botSessionId);
        assert.strictEqual(transcript?.meetingId, meetingId);
        assert.strictEqual(
          transcript && DateTime.formatIso(transcript.recordingStartedAt),
          "2026-12-04T10:00:00.000Z",
        );
        assert.strictEqual(
          transcript && DateTime.formatIso(transcript.createdAt),
          "2026-12-04T11:00:00.000Z",
        );
        assert.deepStrictEqual(transcript?.speakers, ["Alice", "Bob"]);
        assert.deepStrictEqual(segmentsOf(transcript), expectedSegments);
        assert.deepStrictEqual(yield* Ref.get(observed.outcomes), [
          TranscriptionOutcome.cases.Transcribed.make({}),
        ]);
      }),
    ),
  );

  it.effect("sends the whole Recording to speech-to-text once, as joined Ogg audio", () =>
    transcribeIn({ state: "processing" }, (observed) =>
      Effect.gen(function* () {
        yield* transcribe;

        assert.deepStrictEqual(yield* Ref.get(observed.heardAudio), [
          { contentType: "audio/ogg", durationMs: 80_000 },
        ]);
      }),
    ),
  );

  it.effect("keeps the raw speech-to-text result", () =>
    transcribeIn({ state: "processing" }, (observed) =>
      Effect.gen(function* () {
        yield* transcribe;

        assert.deepStrictEqual(yield* Ref.get(observed.archived), [heard.raw]);
      }),
    ),
  );

  it.effect("writes the same Transcript for the same Bot Session when it runs twice", () =>
    transcribeIn({ state: "processing" }, (observed) =>
      Effect.gen(function* () {
        yield* transcribe;
        yield* transcribe;

        const [first, second] = yield* Ref.get(observed.transcripts);
        assert.strictEqual(first?.botSessionId, botSessionId);
        assert.strictEqual(second?.botSessionId, botSessionId);
        assert.deepStrictEqual(segmentsOf(second), segmentsOf(first));
      }),
    ),
  );

  it.effect("reports an empty Recording as failed and writes no Transcript", () =>
    transcribeIn({ state: "processing", recording: Effect.succeed(emptyRecording) }, (observed) =>
      Effect.gen(function* () {
        yield* transcribe;

        const outcomes = yield* Ref.get(observed.outcomes);
        assert.deepStrictEqual(outcomes.map(reasonOf), ["empty_recording"]);
        assert.deepStrictEqual(yield* Ref.get(observed.transcripts), []);
        assert.deepStrictEqual(yield* Ref.get(observed.heardAudio), []);
      }),
    ),
  );

  it.effect("reports a Recording speech-to-text refuses as failed and writes no Transcript", () =>
    transcribeIn(
      {
        state: "processing",
        speechToText: () =>
          Effect.fail(new SpeechToTextError({ retryable: false, cause: "unsupported audio" })),
      },
      (observed) =>
        Effect.gen(function* () {
          yield* transcribe;

          const outcomes = yield* Ref.get(observed.outcomes);
          assert.deepStrictEqual(outcomes.map(reasonOf), ["transcription_failed"]);
          assert.deepStrictEqual(yield* Ref.get(observed.transcripts), []);
        }),
    ),
  );

  it.effect("retries speech-to-text after a passing failure", () =>
    transcribeIn(
      {
        state: "processing",
        speechToText: (attempt) =>
          attempt === 1
            ? Effect.fail(new SpeechToTextError({ retryable: true, cause: "rate limited" }))
            : Effect.succeed(heard),
      },
      (observed) =>
        Effect.gen(function* () {
          const running = yield* Effect.forkChild(transcribe);
          yield* TestClock.adjust(Duration.minutes(1));
          yield* Fiber.join(running);

          assert.deepStrictEqual(
            segmentsOf((yield* Ref.get(observed.transcripts))[0]),
            expectedSegments,
          );
          assert.deepStrictEqual(yield* Ref.get(observed.outcomes), [
            TranscriptionOutcome.cases.Transcribed.make({}),
          ]);
        }),
    ),
  );

  it.effect("fails retryably when speech-to-text keeps failing for a passing reason", () =>
    transcribeIn(
      {
        state: "processing",
        speechToText: () =>
          Effect.fail(new SpeechToTextError({ retryable: true, cause: "provider down" })),
      },
      (observed) =>
        Effect.gen(function* () {
          const running = yield* Effect.forkChild(Effect.flip(transcribe));
          yield* TestClock.adjust(Duration.minutes(5));
          const error = yield* Fiber.join(running);

          assert.strictEqual(error._tag, "TranscriptionRetryableError");
          assert.strictEqual(error.botSessionId, botSessionId);
          assert.deepStrictEqual(yield* Ref.get(observed.outcomes), []);
          assert.deepStrictEqual(yield* Ref.get(observed.transcripts), []);
        }),
    ),
  );

  it.effect("fails retryably when speech-to-text does not answer in time", () =>
    transcribeIn({ state: "processing", speechToText: () => Effect.never }, (observed) =>
      Effect.gen(function* () {
        const running = yield* Effect.forkChild(Effect.flip(transcribe));
        yield* TestClock.adjust(Duration.minutes(16));
        const error = yield* Fiber.join(running);

        assert.strictEqual(error._tag, "TranscriptionRetryableError");
        assert.deepStrictEqual(yield* Ref.get(observed.outcomes), []);
      }),
    ),
  );

  it.effect("fails retryably when the Recording cannot be read", () =>
    transcribeIn(
      {
        state: "processing",
        recording: Effect.fail(new RecordingReadError({ botSessionId, cause: "r2 down" })),
      },
      (observed) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(transcribe);

          assert.strictEqual(error._tag, "TranscriptionRetryableError");
          assert.deepStrictEqual(yield* Ref.get(observed.outcomes), []);
        }),
    ),
  );

  it.effect(
    "fails retryably when the outcome cannot be reported, after writing the Transcript",
    () =>
      transcribeIn(
        {
          state: "processing",
          report: Effect.fail(
            new BotSessionUnavailableError({ botSessionId, cause: "object busy" }),
          ),
        },
        (observed) =>
          Effect.gen(function* () {
            const error = yield* Effect.flip(transcribe);

            assert.strictEqual(error._tag, "TranscriptionRetryableError");
            assert.strictEqual((yield* Ref.get(observed.transcripts)).length, 1);
          }),
      ),
  );

  it.effect("deletes the Recording of a cancelled Bot Session and writes no Transcript", () =>
    transcribeIn({ state: "cancelled" }, (observed) =>
      Effect.gen(function* () {
        yield* transcribe;

        assert.deepStrictEqual(yield* Ref.get(observed.removed), [botSessionId]);
        assert.deepStrictEqual(yield* Ref.get(observed.transcripts), []);
        assert.deepStrictEqual(yield* Ref.get(observed.outcomes), []);
        assert.deepStrictEqual(yield* Ref.get(observed.heardAudio), []);
      }),
    ),
  );

  it.effect("leaves a Bot Session that already ended alone", () =>
    transcribeIn({ state: "done" }, (observed) =>
      Effect.gen(function* () {
        yield* transcribe;

        assert.deepStrictEqual(yield* Ref.get(observed.transcripts), []);
        assert.deepStrictEqual(yield* Ref.get(observed.outcomes), []);
        assert.deepStrictEqual(yield* Ref.get(observed.removed), []);
      }),
    ),
  );

  it.effect("ignores a Bot Session it cannot find", () =>
    transcribeIn({ state: undefined }, (observed) =>
      Effect.gen(function* () {
        yield* transcribe;

        assert.deepStrictEqual(yield* Ref.get(observed.transcripts), []);
        assert.deepStrictEqual(yield* Ref.get(observed.outcomes), []);
      }),
    ),
  );
});
