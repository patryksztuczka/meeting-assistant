import type { UserId } from "@meeting-assistant/domain/identity/user";
import type { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import type { TranscriptFormat } from "@meeting-assistant/domain/transcripts/transcript";
import { Context } from "effect";
import type { DateTime, Effect } from "effect";

import type { TranscriptLinkInvalidError } from "./transcripts.errors.ts";

export interface TranscriptLinkRequest {
  readonly userId: UserId;
  readonly meetingId: MeetingId;
  readonly format: TranscriptFormat;
}

export interface TranscriptLinkClaims extends TranscriptLinkRequest {
  readonly expiresAt: DateTime.Utc;
}

export interface SignedTranscriptLink {
  readonly url: string;
  readonly expiresAt: DateTime.Utc;
}

export interface TranscriptLinksApi {
  readonly sign: (request: TranscriptLinkRequest) => Effect.Effect<SignedTranscriptLink>;
  readonly verify: (
    token: string,
  ) => Effect.Effect<TranscriptLinkClaims, TranscriptLinkInvalidError>;
}

export class TranscriptLinks extends Context.Service<TranscriptLinks, TranscriptLinksApi>()(
  "meeting-assistant/core/transcripts/TranscriptLinks",
) {}
