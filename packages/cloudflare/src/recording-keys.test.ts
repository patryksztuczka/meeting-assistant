import { assert, describe, it } from "@effect/vitest";
import { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Option, Schema } from "effect";

import {
  inRecordingOrder,
  parseRecordingPartKey,
  recordingPartKey,
  recordingPrefix,
  speechToTextKey,
} from "./recording-keys.ts";

const botSessionId = BotSessionId.make("8a5f1c9e-3b2d-4e7f-9a1b-2c3d4e5f6a7b");

describe("recording keys", () => {
  it("lays an Audio Chunk out by Bot Session, attempt and sequence", () => {
    assert.strictEqual(
      recordingPartKey(botSessionId, { kind: "audio", attempt: 2, seq: 17 }),
      "recordings/8a5f1c9e-3b2d-4e7f-9a1b-2c3d4e5f6a7b/002/audio/000017.ogg",
    );
  });

  it("lays a Speaker Timeline part out next to the audio", () => {
    assert.strictEqual(
      recordingPartKey(botSessionId, { kind: "speakers", attempt: 1, seq: 0 }),
      "recordings/8a5f1c9e-3b2d-4e7f-9a1b-2c3d4e5f6a7b/001/speakers/000000.jsonl",
    );
  });

  it("keeps every part of a Recording under one prefix", () => {
    const key = recordingPartKey(botSessionId, { kind: "audio", attempt: 12, seq: 345 });

    assert.isTrue(key.startsWith(recordingPrefix(botSessionId)));
  });

  it("keeps the raw speech-to-text result apart from the Recording", () => {
    assert.strictEqual(
      speechToTextKey(botSessionId),
      "transcripts/8a5f1c9e-3b2d-4e7f-9a1b-2c3d4e5f6a7b/speech-to-text.json",
    );
  });

  it("reads back a key it wrote", () => {
    const part = { kind: "speakers", attempt: 3, seq: 1_234_567 } as const;

    assert.deepStrictEqual(
      parseRecordingPartKey(recordingPartKey(botSessionId, part)),
      Option.some(part),
    );
  });

  it("ignores keys that are not Recording parts", () => {
    for (const key of [
      speechToTextKey(botSessionId),
      "recordings/8a5f1c9e-3b2d-4e7f-9a1b-2c3d4e5f6a7b/001/audio/000001.wav",
      "recordings/8a5f1c9e-3b2d-4e7f-9a1b-2c3d4e5f6a7b/1/audio/000001.ogg",
      "recordings/8a5f1c9e-3b2d-4e7f-9a1b-2c3d4e5f6a7b/001/video/000001.ogg",
    ]) {
      assert.isTrue(Option.isNone(parseRecordingPartKey(key)), key);
    }
  });

  it.prop(
    "orders parts by attempt, then sequence, whatever their key length",
    [
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2000 })),
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_000_000 })),
    ],
    ([attempt, seq]) => {
      const key = recordingPartKey(botSessionId, { kind: "audio", attempt, seq });
      const parsed = Option.getOrThrow(parseRecordingPartKey(key));

      return (
        parsed.attempt === attempt &&
        parsed.seq === seq &&
        inRecordingOrder(parsed, { kind: "audio", attempt, seq: seq + 1 }) < 0 &&
        inRecordingOrder(parsed, { kind: "audio", attempt: attempt + 1, seq: 0 }) < 0
      );
    },
  );
});
