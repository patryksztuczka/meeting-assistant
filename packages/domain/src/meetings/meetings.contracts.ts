import { defineContract, toHttpApiGroup, toToolkit } from "@meeting-assistant/capability";
import { Schema } from "effect";
import { OpenApi } from "effect/http-api";

import { HttpAuthentication } from "../identity/authentication.ts";
import {
  BotNotCancellableError,
  BotSessionUnreachableError,
  MeetingNotFoundError,
  MeetingNotSkippableError,
} from "./meeting.errors.ts";
import { Meeting, MeetingId, MeetingLink, MeetingRangeInput, MeetingSummary } from "./meeting.ts";

export const SendBot = defineContract("sendBot", {
  title: "Send a Notetaker",
  description:
    "Send a Notetaker to a Microsoft Teams or Google Meet meeting by its join link. It joins as a guest named after the signed-in User, waits in the lobby until someone lets it in, records the meeting and makes a Transcript. Sending the same link again while its Notetaker is still active returns that Meeting and sends nothing new. Returns the Meeting with its Bot Sessions, newest first; call getMeeting later to follow its state.",
  input: Schema.Struct({ meetingLink: MeetingLink }),
  output: Meeting,
  failure: Schema.Never,
  annotations: { openWorld: true },
  http: { method: "POST", path: "/", status: 201 },
});

export const CancelBot = defineContract("cancelBot", {
  title: "Cancel a Notetaker",
  description:
    "Stop the Notetaker of a Meeting: it leaves the meeting if it joined, nothing is transcribed and the audio recorded so far is deleted. Works while the latest Bot Session is scheduled, starting, in the lobby or recording. Pass the Meeting id from sendBot or listMeetings. Fails with BotNotCancellableError once recording has ended, and with BotSessionUnreachableError when the Notetaker did not answer; try again a little later.",
  input: Schema.Struct({ id: MeetingId }),
  output: Meeting,
  failure: Schema.Union([MeetingNotFoundError, BotNotCancellableError, BotSessionUnreachableError]),
  annotations: { destructive: true, idempotent: true },
  http: { method: "POST", path: "/:id/cancel" },
});

export const GetMeeting = defineContract("getMeeting", {
  title: "Get a meeting",
  description:
    "Get one Meeting the signed-in User may read: its link, platform, start, Owner and every Bot Session, newest first. Each Bot Session has its state and a history of what happened, each entry with a sentence to relay to the User. Use it to tell the User why a Notetaker did not record, for example that nobody let it into the meeting. Fails with MeetingNotFoundError when the Meeting does not exist or the User may not read it.",
  input: Schema.Struct({ id: MeetingId }),
  output: Meeting,
  failure: MeetingNotFoundError,
  annotations: { readOnly: true, idempotent: true },
  http: { method: "GET", path: "/:id" },
});

export const ListMeetings = defineContract("listMeetings", {
  title: "List meetings",
  description:
    "List the Meetings of the signed-in User that start between from and to, each with the state of its latest Bot Session and one sentence about it. Without from and to it lists the last 7 days through tomorrow; a range is at most 92 days. Call getMeeting with an id for the details.",
  input: MeetingRangeInput,
  output: Schema.Struct({ meetings: Schema.Array(MeetingSummary) }),
  failure: Schema.Never,
  annotations: { readOnly: true, idempotent: true },
  http: { method: "GET", path: "/" },
});

export const SkipMeeting = defineContract("skipMeeting", {
  title: "Skip a meeting",
  description:
    "Send no Notetaker to one calendar Meeting the signed-in User owns, leaving their Bot Policy as it is. A Notetaker already scheduled is cancelled before this returns. Pass the Meeting id from listMeetings. Fails with MeetingNotSkippableError for an Ad-hoc Meeting or one the Notetaker already joined; call cancelBot for those.",
  input: Schema.Struct({ id: MeetingId }),
  output: Meeting,
  failure: Schema.Union([MeetingNotFoundError, MeetingNotSkippableError]),
  annotations: { destructive: true, idempotent: true },
  http: { method: "POST", path: "/:id/skip" },
});

export const MeetingsContracts = [
  SendBot,
  CancelBot,
  GetMeeting,
  ListMeetings,
  SkipMeeting,
] as const;

export class MeetingsHttpApi extends toHttpApiGroup("meetings", MeetingsContracts)
  .middleware(HttpAuthentication)
  .prefix("/api/meetings")
  .annotateMerge(OpenApi.annotations({ title: "Meetings" })) {}

export const MeetingsToolkit = toToolkit(MeetingsContracts);
