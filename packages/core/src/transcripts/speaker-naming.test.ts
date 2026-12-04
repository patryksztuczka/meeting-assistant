import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import { nameSpeakers } from "./speaker-naming.ts";
import type { TimedUtterance, TimelineTurn } from "./speaker-naming.ts";

const said = (startMs: number, endMs: number, label?: string): TimedUtterance => ({
  startMs,
  endMs,
  text: `said at ${startMs}`,
  speakerLabel: Option.fromNullishOr(label),
});

const speaks = (speaker: string, fromMs: number, toMs?: number): ReadonlyArray<TimelineTurn> =>
  toMs === undefined
    ? [{ atMs: fromMs, speaker, speaking: true }]
    : [
        { atMs: fromMs, speaker, speaking: true },
        { atMs: toMs, speaker, speaking: false },
      ];

const byTime = (turns: ReadonlyArray<TimelineTurn>) =>
  [...turns].sort((left, right) => left.atMs - right.atMs);

describe("nameSpeakers", () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly utterances: ReadonlyArray<TimedUtterance>;
    readonly turns: ReadonlyArray<TimelineTurn>;
    readonly attemptStartsMs?: ReadonlyArray<number>;
    readonly expected: ReadonlyArray<string>;
  }> = [
    {
      name: "names each label after the Speaker the timeline shows during it",
      utterances: [said(0, 4_000, "A"), said(5_000, 9_000, "B"), said(10_000, 12_000, "A")],
      turns: byTime([
        ...speaks("Alice", 0, 4_500),
        ...speaks("Bob", 4_800, 9_200),
        ...speaks("Alice", 9_900, 12_100),
      ]),
      expected: ["Alice", "Bob", "Alice"],
    },
    {
      name: "names a label by the most overlap across all its utterances",
      utterances: [said(0, 10_000, "A"), said(20_000, 30_000, "A")],
      turns: byTime([...speaks("Bob", 0, 6_000), ...speaks("Alice", 6_000, 30_000)]),
      expected: ["Alice", "Alice"],
    },
    {
      name: "names overlapping speech after whoever spoke longer during it",
      utterances: [said(0, 10_000, "A")],
      turns: byTime([...speaks("Alice", 0, 10_000), ...speaks("Bob", 3_000, 5_000)]),
      expected: ["Alice"],
    },
    {
      name: "numbers labels that match no name in order of first appearance",
      utterances: [
        said(0, 1_000, "X"),
        said(2_000, 3_000, "A"),
        said(20_000, 21_000, "Y"),
        said(22_000, 23_000, "X"),
      ],
      turns: speaks("Alice", 2_000, 3_000),
      expected: ["Speaker 1", "Alice", "Speaker 2", "Speaker 1"],
    },
    {
      name: "names an unlabeled utterance after whoever spoke during it",
      utterances: [said(0, 4_000), said(5_000, 9_000)],
      turns: byTime([...speaks("Alice", 0, 4_000), ...speaks("Bob", 5_000, 9_000)]),
      expected: ["Alice", "Bob"],
    },
    {
      name: "calls an unlabeled utterance nobody spoke during an unknown speaker",
      utterances: [said(0, 4_000)],
      turns: speaks("Alice", 10_000, 12_000),
      expected: ["Unknown speaker"],
    },
    {
      name: "keeps a Speaker who never stopped speaking speaking until the end",
      utterances: [said(50_000, 55_000, "A")],
      turns: speaks("Alice", 40_000),
      expected: ["Alice"],
    },
    {
      name: "names a Speaker who talks in two attempts the same in both",
      utterances: [said(10_000, 20_000, "A"), said(130_000, 140_000, "A")],
      turns: byTime([...speaks("Alice", 10_000, 20_000), ...speaks("Alice", 130_000, 140_000)]),
      attemptStartsMs: [120_000],
      expected: ["Alice", "Alice"],
    },
    {
      name: "stops a Speaker the lost Bot never saw stop at the rejoin",
      utterances: [said(10_000, 20_000, "A"), said(125_000, 135_000, "B")],
      turns: byTime([...speaks("Alice", 10_000), ...speaks("Bob", 124_000, 136_000)]),
      attemptStartsMs: [120_000],
      expected: ["Alice", "Bob"],
    },
    {
      name: "names a single instant after whoever was speaking at it",
      utterances: [said(3_000, 3_000)],
      turns: speaks("Alice", 2_000, 4_000),
      expected: ["Alice"],
    },
  ];

  it.each(cases)("$name", ({ utterances, turns, attemptStartsMs = [], expected }) => {
    const named = nameSpeakers({ utterances, turns, attemptStartsMs });

    assert.deepStrictEqual(
      named.segments.map((segment) => segment.speaker),
      expected,
    );
  });

  it("keeps each utterance's time and text in its Segment", () => {
    const named = nameSpeakers({
      utterances: [said(1_000, 2_500, "A")],
      turns: speaks("Alice", 0, 3_000),
      attemptStartsMs: [],
    });

    assert.deepStrictEqual(
      named.segments.map(({ speaker, startMs, endMs, text }) => ({
        speaker,
        startMs,
        endMs,
        text,
      })),
      [{ speaker: "Alice", startMs: 1_000, endMs: 2_500, text: "said at 1000" }],
    );
  });

  it("lists each Speaker once in order of first appearance", () => {
    const named = nameSpeakers({
      utterances: [said(0, 1_000, "B"), said(2_000, 3_000, "A"), said(4_000, 5_000, "B")],
      turns: byTime([...speaks("Bob", 0, 1_000), ...speaks("Alice", 2_000, 3_000)]),
      attemptStartsMs: [],
    });

    assert.deepStrictEqual(named.speakers, ["Bob", "Alice"]);
  });

  it("names nobody in an empty Recording", () => {
    const named = nameSpeakers({ utterances: [], turns: [], attemptStartsMs: [] });

    assert.deepStrictEqual(named, { speakers: [], segments: [] });
  });
});
