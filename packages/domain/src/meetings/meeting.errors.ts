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

export class NotMeetingOwnerOrAdminError extends Schema.TaggedError<
  NotMeetingOwnerOrAdminError,
  { readonly brand: unique symbol }
>()(
  "NotMeetingOwnerOrAdminError",
  { meetingId: MeetingId, operation: Schema.String },
  { httpApiStatus: 403 },
) {
  override get message(): string {
    return `Only the Owner of this Meeting or an Admin can ${this.operation}. Ask its Owner or an Admin.`;
  }
}

export class MeetingNotDeletableError extends Schema.TaggedError<
  MeetingNotDeletableError,
  { readonly brand: unique symbol }
>()(
  "MeetingNotDeletableError",
  { meetingId: MeetingId, reason: Schema.Literals(["notetaker_active", "not_ended"]) },
  { httpApiStatus: 409 },
) {
  override get message(): string {
    return this.reason === "notetaker_active"
      ? "The Notetaker is still busy with this Meeting. Call cancelBot to stop it, or wait until its Transcript is ready, then delete the Meeting."
      : "This Meeting has not ended yet. Delete it once it is over; to keep the Notetaker away, call skipMeeting.";
  }
}

export class MeetingDeletionIncompleteError extends Schema.TaggedError<
  MeetingDeletionIncompleteError,
  { readonly brand: unique symbol }
>()("MeetingDeletionIncompleteError", { meetingId: MeetingId }, { httpApiStatus: 503 }) {
  override get message(): string {
    return "Deleting this Meeting stopped before it finished, and what was deleted does not come back. Call deleteMeeting again to finish.";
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
