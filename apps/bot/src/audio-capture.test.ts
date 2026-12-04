import { assert, describe, it } from "@effect/vitest";
import { Result } from "effect";

import { parseSegmentLine } from "./audio-capture.ts";

describe("parseSegmentLine", () => {
  it("reads a closed segment from ffmpeg's segment list", () => {
    assert.deepStrictEqual(
      parseSegmentLine("chunk-000002.ogg,60.000000,67.466500"),
      Result.succeed({ file: "chunk-000002.ogg", seq: 2, startMs: 60_000, endMs: 67_467 }),
    );
  });

  it("skips anything else ffmpeg prints", () => {
    assert.isTrue(Result.isFailure(parseSegmentLine("size=N/A time=00:00:03.00")));
  });
});
