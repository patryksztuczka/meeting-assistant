import { assert, describe, it } from "@effect/vitest";
import { RecordingReadError } from "@meeting-assistant/core/meetings";
import { SpeechToText } from "@meeting-assistant/core/transcripts";
import type { SpeechToTextAudio } from "@meeting-assistant/core/transcripts";
import { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Effect, Option, Stream } from "effect";

import { FakeSpeechToText } from "./fake-speech-to-text.ts";

const audio = (durationMs: number, bytes: Stream.Stream<Uint8Array, RecordingReadError>) =>
  ({ contentType: "audio/ogg", durationMs, bytes }) satisfies SpeechToTextAudio;

const brokenAudio = Stream.fail(
  new RecordingReadError({
    botSessionId: BotSessionId.make("6c1f3a52-2b4e-4d7a-9f0e-1a2b3c4d5e6f"),
    cause: "chunk missing",
  }),
);

describe("FakeSpeechToText", () => {
  it.effect("answers with its script for the audio it heard", () =>
    Effect.gen(function* () {
      const speechToText = yield* SpeechToText;

      const result = yield* speechToText.transcribe(
        audio(42_000, Stream.make(new Uint8Array(3), new Uint8Array(4))),
      );

      assert.deepStrictEqual(result.raw, { durationMs: 42_000, bytes: 7 });
    }).pipe(
      Effect.provide(
        FakeSpeechToText.layerScripted((heard) => ({ utterances: [], raw: { ...heard } })),
      ),
    ),
  );

  it.effect(
    "by default speaks in the fake meeting's cycle: A for 4 s, B for 4 s, then silence",
    () =>
      Effect.gen(function* () {
        const speechToText = yield* SpeechToText;

        const result = yield* speechToText.transcribe(
          audio(26_000, Stream.make(new Uint8Array(1))),
        );

        assert.deepStrictEqual(
          result.utterances.map(({ startMs, endMs, speakerLabel }) => ({
            startMs,
            endMs,
            speakerLabel: Option.getOrNull(speakerLabel),
          })),
          [
            { startMs: 0, endMs: 4_000, speakerLabel: "A" },
            { startMs: 4_000, endMs: 8_000, speakerLabel: "B" },
            { startMs: 12_000, endMs: 16_000, speakerLabel: "A" },
            { startMs: 16_000, endMs: 20_000, speakerLabel: "B" },
            { startMs: 24_000, endMs: 26_000, speakerLabel: "A" },
          ],
        );
      }).pipe(Effect.provide(FakeSpeechToText.layer)),
  );

  it.effect("fails for a passing reason when the audio cannot be read", () =>
    Effect.gen(function* () {
      const speechToText = yield* SpeechToText;

      const error = yield* Effect.flip(speechToText.transcribe(audio(1_000, brokenAudio)));

      assert.strictEqual(error._tag, "SpeechToTextError");
      assert.isTrue(error.retryable);
    }).pipe(Effect.provide(FakeSpeechToText.layer)),
  );
});
