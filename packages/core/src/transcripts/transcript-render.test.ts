import { assert, describe, it } from "@effect/vitest";
import { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import { Segment, TranscriptDocument } from "@meeting-assistant/domain/transcripts/transcript";
import { DateTime, Effect, Schema } from "effect";

import { renderTranscript } from "./transcript-render.ts";
import type { TranscriptSource } from "./transcript-render.ts";

const meetingId = MeetingId.make("0b7e1d2c-3a4f-4b5c-8d6e-7f8091a2b3c4");

const daily: TranscriptSource = {
  meetingId,
  recordingStartedAt: DateTime.makeUnsafe("2026-12-04T10:00:00.000Z"),
  speakers: ["Alice", "Bob"],
  segments: [
    new Segment({ speaker: "Alice", startMs: 1_250, endMs: 19_000, text: "Welcome everyone." }),
    new Segment({
      speaker: "Bob",
      startMs: 3_726_040,
      endMs: 3_731_500,
      text: "Is <b> & --> a tag?",
    }),
  ],
};

describe("renderTranscript", () => {
  it("writes Markdown with the speaker and the time since the recording started", () => {
    const rendered = renderTranscript(daily, "md");

    assert.strictEqual(rendered.format, "md");
    assert.strictEqual(rendered.fileName, "transcript-2026-12-04-0b7e1d2c.md");
    assert.strictEqual(
      rendered.content,
      [
        "# Transcript",
        "",
        "Recorded 2026-12-04 10:00 UTC. Speakers: Alice, Bob.",
        "",
        "**Alice** (00:00:01): Welcome everyone.",
        "",
        "**Bob** (01:02:06): Is <b> & --> a tag?",
        "",
      ].join("\n"),
    );
  });

  it("writes WebVTT cues with millisecond timings and escaped text", () => {
    const rendered = renderTranscript(daily, "vtt");

    assert.strictEqual(rendered.fileName, "transcript-2026-12-04-0b7e1d2c.vtt");
    assert.strictEqual(
      rendered.content,
      [
        "WEBVTT",
        "",
        "1",
        "00:00:01.250 --> 00:00:19.000",
        "<v Alice>Welcome everyone.",
        "",
        "2",
        "01:02:06.040 --> 01:02:11.500",
        "<v Bob>Is &lt;b&gt; &amp; --&gt; a tag?",
        "",
      ].join("\n"),
    );
  });

  it.effect("writes JSON that decodes back into the same TranscriptDocument", () =>
    Effect.gen(function* () {
      const rendered = renderTranscript(daily, "json");

      const decoded = yield* Schema.decodeEffect(Schema.fromJsonString(TranscriptDocument))(
        rendered.content,
      );

      assert.strictEqual(rendered.fileName, "transcript-2026-12-04-0b7e1d2c.json");
      assert.strictEqual(decoded.meetingId, meetingId);
      assert.isTrue(DateTime.Equivalence(decoded.recordingStartedAt, daily.recordingStartedAt));
      assert.deepStrictEqual(decoded.speakers, ["Alice", "Bob"]);
      assert.deepStrictEqual(decoded.segments, daily.segments);
    }),
  );

  it("writes a Transcript without Segments", () => {
    const rendered = renderTranscript({ ...daily, speakers: [], segments: [] }, "md");

    assert.strictEqual(
      rendered.content,
      "# Transcript\n\nRecorded 2026-12-04 10:00 UTC. Nobody spoke.\n",
    );
  });
});
