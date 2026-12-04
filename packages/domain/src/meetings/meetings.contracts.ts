import { defineContract, toHttpApiGroup, toToolkit } from "@meeting-assistant/capability";
import { Schema } from "effect";
import { OpenApi } from "effect/http-api";

import { HttpAuthentication } from "../identity/authentication.ts";
import { NotAMemberError } from "../organization/organization.errors.ts";
import {
  BotNotCancellableError,
  BotSessionUnreachableError,
  MeetingDeletionIncompleteError,
  MeetingNotDeletableError,
  MeetingNotFoundError,
  MeetingNotSkippableError,
  NoMemberWithEmailError,
  NotMeetingOwnerError,
  NotMeetingOwnerOrAdminError,
} from "./meeting.errors.ts";
import {
  Meeting,
  MeetingDeletion,
  MeetingId,
  MeetingLink,
  MeetingRangeInput,
  MeetingSummary,
  MemberEmail,
} from "./meeting.ts";

export const SendBot = defineContract("sendBot", {
  title: "Send a Notetaker",
  description:
    "Send a Notetaker to a Microsoft Teams or Google Meet meeting by its join link. It joins as a guest named after the signed-in User, waits in the lobby until someone lets it in, records the meeting and makes a Transcript. Sending the same link again while its Notetaker is still active returns that Meeting and sends nothing new. Returns the Meeting with its Bot Sessions, newest first; call getMeeting later to follow its state. Fails with NotAMemberError when the signed-in User is not a Member.",
  input: Schema.Struct({ meetingLink: MeetingLink }),
  output: Meeting,
  failure: NotAMemberError,
  annotations: { openWorld: true },
  http: { method: "POST", path: "/", status: 201 },
});

export const CancelBot = defineContract("cancelBot", {
  title: "Cancel a Notetaker",
  description:
    "Stop the Notetaker of a Meeting: it leaves the meeting if it joined, nothing is transcribed and the audio recorded so far is deleted. Works while the latest Bot Session is scheduled, starting, in the lobby or recording. Pass the Meeting id from sendBot or listMeetings. Only the Meeting's Owner can cancel; anyone else gets NotMeetingOwnerError. Fails with BotNotCancellableError once recording has ended, and with BotSessionUnreachableError when the Notetaker did not answer; try again a little later.",
  input: Schema.Struct({ id: MeetingId }),
  output: Meeting,
  failure: Schema.Union([
    MeetingNotFoundError,
    NotMeetingOwnerError,
    BotNotCancellableError,
    BotSessionUnreachableError,
  ]),
  annotations: { destructive: true, idempotent: true },
  http: { method: "POST", path: "/:id/cancel" },
});

export const GetMeeting = defineContract("getMeeting", {
  title: "Get a meeting",
  description:
    "Get one Meeting the signed-in User may read: its link, platform, start, Owner, the Members it was shared with and every Bot Session, newest first. Each Bot Session has its state and a history of what happened, each entry with a sentence to relay to the User. Use it to tell the User why a Notetaker did not record, for example that nobody let it into the meeting. Fails with MeetingNotFoundError when the Meeting does not exist or the User may not read it.",
  input: Schema.Struct({ id: MeetingId }),
  output: Meeting,
  failure: MeetingNotFoundError,
  annotations: { readOnly: true, idempotent: true },
  http: { method: "GET", path: "/:id" },
});

export const ListMeetings = defineContract("listMeetings", {
  title: "List meetings",
  description:
    "List the Meetings the signed-in User may read that start between from and to: the ones they own, the ones they were invited to and did not decline, and the ones shared with them. Each comes with the state of its latest Bot Session and one sentence about it. Without from and to it lists the last 7 days through tomorrow; a range is at most 92 days. Call getMeeting with an id for the details.",
  input: MeetingRangeInput,
  output: Schema.Struct({ meetings: Schema.Array(MeetingSummary) }),
  failure: Schema.Never,
  annotations: { readOnly: true, idempotent: true },
  http: { method: "GET", path: "/" },
});

export const SkipMeeting = defineContract("skipMeeting", {
  title: "Skip a meeting",
  description:
    "Send no Notetaker to one calendar Meeting the signed-in User owns, leaving their Bot Policy as it is. A Notetaker already scheduled is cancelled before this returns. Pass the Meeting id from listMeetings. Fails with NotMeetingOwnerError for a Meeting someone else owns, and with MeetingNotSkippableError for an Ad-hoc Meeting or one the Notetaker already joined; call cancelBot for those.",
  input: Schema.Struct({ id: MeetingId }),
  output: Meeting,
  failure: Schema.Union([MeetingNotFoundError, NotMeetingOwnerError, MeetingNotSkippableError]),
  annotations: { destructive: true, idempotent: true },
  http: { method: "POST", path: "/:id/skip" },
});

export const ShareMeeting = defineContract("shareMeeting", {
  title: "Share a meeting",
  description:
    "Let another Member read a Meeting and its Transcript. Pass the Meeting id from listMeetings and the Member's email address. Members invited to the meeting who did not decline can read it already. Only the Meeting's Owner can share it. Sharing again changes nothing. Returns the Meeting with everyone it is shared with. Fails with NoMemberWithEmailError when no Member of the Organization has that email address, and with NotMeetingOwnerError for a Meeting someone else owns.",
  input: Schema.Struct({ id: MeetingId, memberEmail: MemberEmail }),
  output: Meeting,
  failure: Schema.Union([MeetingNotFoundError, NotMeetingOwnerError, NoMemberWithEmailError]),
  annotations: { idempotent: true },
  http: { method: "POST", path: "/:id/shares" },
});

export const UnshareMeeting = defineContract("unshareMeeting", {
  title: "Stop sharing a meeting",
  description:
    "Take back a Share: the Member no longer reads the Meeting or its Transcript, unless they were invited to it and did not decline. Download links they already have stop working. Pass the Meeting id and the Member's email address. Only the Meeting's Owner can unshare. Unsharing again changes nothing. Returns the Meeting with everyone it is still shared with. Fails with NoMemberWithEmailError when no Member of the Organization has that email address, and with NotMeetingOwnerError for a Meeting someone else owns.",
  input: Schema.Struct({ id: MeetingId, memberEmail: MemberEmail }),
  output: Meeting,
  failure: Schema.Union([MeetingNotFoundError, NotMeetingOwnerError, NoMemberWithEmailError]),
  annotations: { destructive: true, idempotent: true },
  http: { method: "DELETE", path: "/:id/shares" },
});

export const DeleteMeeting = defineContract("deleteMeeting", {
  title: "Delete a meeting",
  description:
    "Permanently delete a Meeting: its recorded audio, its Transcript and everything else stored about it. There is no undo and no copy is kept, so confirm with the User before calling this. Pass the Meeting id from listMeetings. Only the Meeting's Owner or an Admin can delete it; another Member who can read it gets NotMeetingOwnerOrAdminError. Fails with MeetingNotDeletableError while its Notetaker is still scheduled, in the meeting or transcribing, or before a calendar Meeting has ended. Returns deleted false when there is no Meeting with that id the User may delete, for example because it was deleted already; calling it again changes nothing. Fails with MeetingDeletionIncompleteError when storage did not answer; call it again to finish. Meetings are also deleted on their own once the Organization's Retention period has passed since they ended.",
  input: Schema.Struct({ id: MeetingId }),
  output: MeetingDeletion,
  failure: Schema.Union([
    NotMeetingOwnerOrAdminError,
    MeetingNotDeletableError,
    MeetingDeletionIncompleteError,
  ]),
  annotations: { destructive: true, idempotent: true },
  http: { method: "DELETE", path: "/:id" },
});

export const MeetingsContracts = [
  SendBot,
  CancelBot,
  GetMeeting,
  ListMeetings,
  SkipMeeting,
  ShareMeeting,
  UnshareMeeting,
  DeleteMeeting,
] as const;

export class MeetingsHttpApi extends toHttpApiGroup("meetings", MeetingsContracts)
  .middleware(HttpAuthentication)
  .prefix("/api/meetings")
  .annotateMerge(OpenApi.annotations({ title: "Meetings" })) {}

export const MeetingsToolkit = toToolkit(MeetingsContracts);
