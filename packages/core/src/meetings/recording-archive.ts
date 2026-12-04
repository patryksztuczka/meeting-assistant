import { Attempt, SpeakerTurn } from "@meeting-assistant/domain/meetings/bot-protocol";
import type { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Context, Schema } from "effect";
import type { Effect, Stream } from "effect";

import type { RecordingReadError, RecordingWriteError } from "./meetings.errors.ts";

const Seq = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const RecordingPart = Schema.TaggedUnion({
  AudioChunk: {
    attempt: Attempt,
    seq: Seq,
    startedAt: Schema.DateTimeUtc,
    durationMs: Seq,
    bytes: Schema.Uint8Array,
  },
  SpeakerTimeline: {
    attempt: Attempt,
    seq: Seq,
    turns: Schema.Array(SpeakerTurn),
  },
});

export type RecordingPart = typeof RecordingPart.Type;

export type AudioChunk = Omit<typeof RecordingPart.cases.AudioChunk.Type, "_tag" | "bytes">;

export interface Recording {
  readonly chunks: ReadonlyArray<AudioChunk>;
  readonly speakerTimeline: ReadonlyArray<SpeakerTurn>;
  readonly audio: Stream.Stream<Uint8Array, RecordingReadError>;
}

export interface RecordingArchiveApi {
  readonly put: (id: BotSessionId, part: RecordingPart) => Effect.Effect<void, RecordingWriteError>;
  readonly read: (id: BotSessionId) => Effect.Effect<Recording, RecordingReadError>;
  readonly remove: (id: BotSessionId) => Effect.Effect<void, RecordingWriteError>;
}

export class RecordingArchive extends Context.Service<RecordingArchive, RecordingArchiveApi>()(
  "meeting-assistant/core/meetings/RecordingArchive",
) {}
