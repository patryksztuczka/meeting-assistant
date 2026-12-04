import { SpeechToText, SpeechToTextError } from "@meeting-assistant/core/transcripts";
import type {
  SpeechToTextAudio,
  SpeechToTextResult,
  Utterance,
} from "@meeting-assistant/core/transcripts";
import { Array, Effect, Layer, Option, Stream } from "effect";

const TURN_MS = 4_000;

const CYCLE = [Option.some("A"), Option.some("B"), Option.none<string>()] as const;

export interface HeardAudio {
  readonly durationMs: number;
  readonly bytes: number;
}

export type FakeScript = (heard: HeardAudio) => SpeechToTextResult;

const turnsOfTwoLabels: FakeScript = (heard) => {
  const utterances = Array.makeBy(Math.max(1, Math.ceil(heard.durationMs / TURN_MS)), (turn) =>
    Option.map(CYCLE[turn % CYCLE.length] ?? Option.none<string>(), (label) => ({
      startMs: turn * TURN_MS,
      endMs: Math.min((turn + 1) * TURN_MS, heard.durationMs),
      text: `Scripted speech ${turn + 1}.`,
      speakerLabel: Option.some(label),
    })),
  ).flatMap(Option.toArray) satisfies ReadonlyArray<Utterance>;

  return {
    utterances,
    raw: { provider: "fake", durationMs: heard.durationMs, bytes: heard.bytes },
  };
};

const layerScripted = (script: FakeScript) =>
  Layer.succeed(SpeechToText, {
    transcribe: Effect.fn("FakeSpeechToText.transcribe")(function* (audio: SpeechToTextAudio) {
      const bytes = yield* Stream.runFold(
        audio.bytes,
        () => 0,
        (total, part) => total + part.byteLength,
      ).pipe(Effect.mapError((cause) => new SpeechToTextError({ retryable: true, cause })));

      return script({ durationMs: audio.durationMs, bytes });
    }),
  });

export const FakeSpeechToText = { layer: layerScripted(turnsOfTwoLabels), layerScripted };
