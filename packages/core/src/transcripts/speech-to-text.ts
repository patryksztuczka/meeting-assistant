import { Context } from "effect";
import type { Effect, Option, Schema, Stream } from "effect";

import type { RecordingReadError } from "../meetings/index.ts";
import type { SpeechToTextError } from "./transcripts.errors.ts";

export interface SpeechToTextAudio {
  readonly contentType: "audio/ogg";
  readonly durationMs: number;
  readonly bytes: Stream.Stream<Uint8Array, RecordingReadError>;
}

export interface Utterance {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly speakerLabel: Option.Option<string>;
}

export interface SpeechToTextResult {
  readonly utterances: ReadonlyArray<Utterance>;
  readonly raw: Schema.Json;
}

export interface SpeechToTextApi {
  readonly transcribe: (
    audio: SpeechToTextAudio,
  ) => Effect.Effect<SpeechToTextResult, SpeechToTextError>;
}

export class SpeechToText extends Context.Service<SpeechToText, SpeechToTextApi>()(
  "meeting-assistant/core/transcripts/SpeechToText",
) {}
