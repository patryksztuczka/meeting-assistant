import { Schema } from "effect";

import { BotSessionState, MeetingId } from "./meeting.ts";

export class MeetingNotFoundError extends Schema.TaggedError<
  MeetingNotFoundError,
  { readonly brand: unique symbol }
>()("MeetingNotFoundError", { meetingId: MeetingId }, { httpApiStatus: 404 }) {}

export class BotNotCancellableError extends Schema.TaggedError<
  BotNotCancellableError,
  { readonly brand: unique symbol }
>()(
  "BotNotCancellableError",
  { meetingId: MeetingId, state: BotSessionState },
  { httpApiStatus: 409 },
) {}

export class BotSessionUnreachableError extends Schema.TaggedError<
  BotSessionUnreachableError,
  { readonly brand: unique symbol }
>()("BotSessionUnreachableError", { meetingId: MeetingId }, { httpApiStatus: 503 }) {}
