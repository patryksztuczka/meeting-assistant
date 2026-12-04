import { assert, describe, it } from "@effect/vitest";
import { DateTime } from "effect";

import type { AudioChunk } from "../meetings/index.ts";
import {
  attemptStartsMs,
  joinedDurationMs,
  sinceRecordingStart,
  toRecordingTime,
} from "./recording-time.ts";

const recordingStartedAt = DateTime.makeUnsafe("2026-12-04T10:00:00.000Z");

const chunk = (
  attempt: number,
  seq: number,
  startedAt: string,
  durationMs: number,
): AudioChunk => ({
  attempt,
  seq,
  startedAt: DateTime.makeUnsafe(startedAt),
  durationMs,
});

const continuous = [
  chunk(1, 0, "2026-12-04T10:00:00.000Z", 30_000),
  chunk(1, 1, "2026-12-04T10:00:30.000Z", 30_000),
];

const withRejoinGap = [
  chunk(1, 0, "2026-12-04T10:00:00.000Z", 30_000),
  chunk(1, 1, "2026-12-04T10:00:30.000Z", 20_000),
  chunk(2, 0, "2026-12-04T10:02:00.000Z", 30_000),
];

describe("toRecordingTime", () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly chunks: ReadonlyArray<AudioChunk>;
    readonly span: { readonly startMs: number; readonly endMs: number };
    readonly expected: { readonly startMs: number; readonly endMs: number };
  }> = [
    {
      name: "keeps offsets in continuous audio",
      chunks: continuous,
      span: { startMs: 12_000, endMs: 41_500 },
      expected: { startMs: 12_000, endMs: 41_500 },
    },
    {
      name: "moves speech after a rejoin past the gap",
      chunks: withRejoinGap,
      span: { startMs: 55_000, endMs: 60_000 },
      expected: { startMs: 125_000, endMs: 130_000 },
    },
    {
      name: "ends speech that stops at the last byte before a gap before the gap",
      chunks: withRejoinGap,
      span: { startMs: 45_000, endMs: 50_000 },
      expected: { startMs: 45_000, endMs: 50_000 },
    },
    {
      name: "starts speech that begins on the first byte after a gap after the gap",
      chunks: withRejoinGap,
      span: { startMs: 50_000, endMs: 52_000 },
      expected: { startMs: 120_000, endMs: 122_000 },
    },
    {
      name: "keeps the gap inside speech that spans a rejoin",
      chunks: withRejoinGap,
      span: { startMs: 48_000, endMs: 53_000 },
      expected: { startMs: 48_000, endMs: 123_000 },
    },
    {
      name: "places speech in a chunk that started late on its own start",
      chunks: [chunk(1, 0, "2026-12-04T10:00:02.000Z", 30_000)],
      span: { startMs: 1_000, endMs: 2_000 },
      expected: { startMs: 3_000, endMs: 4_000 },
    },
    {
      name: "clamps an offset past the end of the audio to its end",
      chunks: continuous,
      span: { startMs: 59_000, endMs: 61_250 },
      expected: { startMs: 59_000, endMs: 60_000 },
    },
    {
      name: "rounds fractional offsets to whole milliseconds",
      chunks: continuous,
      span: { startMs: 1_000.4, endMs: 1_999.6 },
      expected: { startMs: 1_000, endMs: 2_000 },
    },
    {
      name: "never ends before it starts",
      chunks: continuous,
      span: { startMs: 5_000, endMs: 4_000 },
      expected: { startMs: 5_000, endMs: 5_000 },
    },
  ];

  it.each(cases)("$name", ({ chunks, span, expected }) => {
    assert.deepStrictEqual(toRecordingTime(recordingStartedAt, chunks, span), expected);
  });
});

describe("joinedDurationMs", () => {
  it("adds up the chunks and leaves out the gaps", () => {
    assert.strictEqual(joinedDurationMs(withRejoinGap), 80_000);
  });
});

describe("sinceRecordingStart", () => {
  it("counts milliseconds since the Recording started", () => {
    assert.strictEqual(
      sinceRecordingStart(recordingStartedAt, DateTime.makeUnsafe("2026-12-04T10:01:02.500Z")),
      62_500,
    );
  });

  it("puts a moment before the Recording started at its start", () => {
    assert.strictEqual(
      sinceRecordingStart(recordingStartedAt, DateTime.makeUnsafe("2026-12-04T09:59:58.000Z")),
      0,
    );
  });
});

describe("attemptStartsMs", () => {
  it("lists when each rejoin's audio starts", () => {
    assert.deepStrictEqual(attemptStartsMs(recordingStartedAt, withRejoinGap), [120_000]);
  });

  it("lists nothing for a Recording from one attempt", () => {
    assert.deepStrictEqual(attemptStartsMs(recordingStartedAt, continuous), []);
  });
});
