import { assert, describe, it } from "@effect/vitest";
import { TranscriptionService } from "@meeting-assistant/core/transcripts";
import { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Effect, Layer, Ref } from "effect";

import { handleRecordingStopped } from "./recording-stopped.consumer.ts";

const botSessionId = "6c1f3a52-2b4e-4d7a-9f0e-1a2b3c4d5e6f";

const recordingTranscriptions = (transcribed: Ref.Ref<ReadonlyArray<BotSessionId>>) =>
  Layer.mock(TranscriptionService)({
    transcribe: (id) => Ref.update(transcribed, (ids) => [...ids, id]),
  });

describe("handleRecordingStopped", () => {
  it.effect("transcribes the Bot Session the message names", () =>
    Effect.gen(function* () {
      const transcribed = yield* Ref.make<ReadonlyArray<BotSessionId>>([]);

      yield* handleRecordingStopped({ botSessionId }).pipe(
        Effect.provide(recordingTranscriptions(transcribed)),
      );

      assert.deepStrictEqual(yield* Ref.get(transcribed), [BotSessionId.make(botSessionId)]);
    }),
  );

  it.effect("refuses a message that names no Bot Session and transcribes nothing", () =>
    Effect.gen(function* () {
      const transcribed = yield* Ref.make<ReadonlyArray<BotSessionId>>([]);

      const error = yield* handleRecordingStopped({ botSessionId: "not-a-uuid" }).pipe(
        Effect.provide(recordingTranscriptions(transcribed)),
        Effect.flip,
      );

      assert.strictEqual(error._tag, "SchemaError");
      assert.deepStrictEqual(yield* Ref.get(transcribed), []);
    }),
  );
});
