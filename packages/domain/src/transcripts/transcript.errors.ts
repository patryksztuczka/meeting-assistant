import { Schema } from "effect";

import { BotSessionState, HistoryReason, MeetingId } from "../meetings/meeting.ts";

export class TranscriptNotReadyError extends Schema.TaggedError<
  TranscriptNotReadyError,
  { readonly brand: unique symbol }
>()(
  "TranscriptNotReadyError",
  { meetingId: MeetingId, state: BotSessionState },
  { httpApiStatus: 409 },
) {}

export class NoTranscriptError extends Schema.TaggedError<
  NoTranscriptError,
  { readonly brand: unique symbol }
>()(
  "NoTranscriptError",
  { meetingId: MeetingId, state: BotSessionState, reason: HistoryReason },
  { httpApiStatus: 404 },
) {}
