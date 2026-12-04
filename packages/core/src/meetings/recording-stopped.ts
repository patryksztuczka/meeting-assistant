import { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Context, Schema } from "effect";
import type { Effect } from "effect";

import type { RecordingStoppedPublishError } from "./meetings.errors.ts";

export const RecordingStopped = Schema.Struct({ botSessionId: BotSessionId });

export type RecordingStopped = typeof RecordingStopped.Type;

export interface RecordingStoppedPublisherApi {
  readonly publish: (
    message: RecordingStopped,
  ) => Effect.Effect<void, RecordingStoppedPublishError>;
}

export class RecordingStoppedPublisher extends Context.Service<
  RecordingStoppedPublisher,
  RecordingStoppedPublisherApi
>()("meeting-assistant/core/meetings/RecordingStoppedPublisher") {}
