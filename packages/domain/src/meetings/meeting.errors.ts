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

export class MeetingNotSkippableError extends Schema.TaggedError<
  MeetingNotSkippableError,
  { readonly brand: unique symbol }
>()(
  "MeetingNotSkippableError",
  { meetingId: MeetingId, reason: Schema.Literals(["ad_hoc", "already_joined"]) },
  { httpApiStatus: 409 },
) {
  override get message(): string {
    return this.reason === "ad_hoc"
      ? "Only a calendar Meeting can be skipped. Call cancelBot to stop this Notetaker."
      : "The Notetaker already joined this Meeting. Call cancelBot to stop it.";
  }
}

export class NotMeetingOwnerError extends Schema.TaggedError<
  NotMeetingOwnerError,
  { readonly brand: unique symbol }
>()(
  "NotMeetingOwnerError",
  { meetingId: MeetingId, operation: Schema.String },
  { httpApiStatus: 403 },
) {
  override get message(): string {
    return `Only the Owner of this Meeting can ${this.operation}. Ask its Owner.`;
  }
}

export class NoMemberWithEmailError extends Schema.TaggedError<
  NoMemberWithEmailError,
  { readonly brand: unique symbol }
>()("NoMemberWithEmailError", { email: Schema.String }, { httpApiStatus: 404 }) {
  override get message(): string {
    return `No Member of the Organization has the email address ${this.email}. A Meeting can be shared only with a Member.`;
  }
}
