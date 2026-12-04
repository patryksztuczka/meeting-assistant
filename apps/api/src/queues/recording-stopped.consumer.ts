import { RecordingStopped } from "@meeting-assistant/core/meetings";
import { TranscriptionService } from "@meeting-assistant/core/transcripts";
import { Effect, Schema } from "effect";

const decodeRecordingStopped = Schema.decodeEffect(RecordingStopped);

export const handleRecordingStopped = Effect.fn("handleRecordingStopped")(function* (
  body: typeof RecordingStopped.Encoded,
) {
  const message = yield* decodeRecordingStopped(body);
  const transcription = yield* TranscriptionService;

  yield* transcription.transcribe(message.botSessionId);
});
