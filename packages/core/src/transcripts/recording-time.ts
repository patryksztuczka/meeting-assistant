import { DateTime } from "effect";

import type { AudioChunk } from "../meetings/index.ts";

export interface Span {
  readonly startMs: number;
  readonly endMs: number;
}

interface Placement {
  readonly joinedStartMs: number;
  readonly joinedEndMs: number;
  readonly recordingStartMs: number;
}

export const sinceRecordingStart = (recordingStartedAt: DateTime.Utc, at: DateTime.Utc): number =>
  Math.max(0, DateTime.toEpochMillis(at) - DateTime.toEpochMillis(recordingStartedAt));

export const joinedDurationMs = (chunks: ReadonlyArray<AudioChunk>): number =>
  chunks.reduce((total, chunk) => total + chunk.durationMs, 0);

export const attemptStartsMs = (
  recordingStartedAt: DateTime.Utc,
  chunks: ReadonlyArray<AudioChunk>,
): ReadonlyArray<number> =>
  chunks.flatMap((chunk, index) =>
    index > 0 && chunk.attempt !== chunks[index - 1]?.attempt
      ? [sinceRecordingStart(recordingStartedAt, chunk.startedAt)]
      : [],
  );

const place = (
  recordingStartedAt: DateTime.Utc,
  chunks: ReadonlyArray<AudioChunk>,
): ReadonlyArray<Placement> => {
  let joinedStartMs = 0;

  return chunks.map((chunk) => {
    const placement = {
      joinedStartMs,
      joinedEndMs: joinedStartMs + chunk.durationMs,
      recordingStartMs: sinceRecordingStart(recordingStartedAt, chunk.startedAt),
    };

    joinedStartMs = placement.joinedEndMs;

    return placement;
  });
};

const locate = (
  placements: ReadonlyArray<Placement>,
  offsetMs: number,
  edge: "start" | "end",
): number => {
  const placement =
    placements.find((candidate) =>
      edge === "start" ? offsetMs < candidate.joinedEndMs : offsetMs <= candidate.joinedEndMs,
    ) ?? placements.at(-1);

  if (placement === undefined) {
    return Math.max(0, offsetMs);
  }

  const intoChunk = Math.min(
    Math.max(0, offsetMs - placement.joinedStartMs),
    placement.joinedEndMs - placement.joinedStartMs,
  );

  return placement.recordingStartMs + intoChunk;
};

export const toRecordingTime = (
  recordingStartedAt: DateTime.Utc,
  chunks: ReadonlyArray<AudioChunk>,
  span: Span,
): Span => {
  const placements = place(recordingStartedAt, chunks);
  const startMs = Math.round(locate(placements, span.startMs, "start"));
  const endMs = Math.round(locate(placements, span.endMs, "end"));

  return { startMs, endMs: Math.max(startMs, endMs) };
};
