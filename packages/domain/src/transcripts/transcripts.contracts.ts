import { defineContract, toHttpApiGroup, toToolkit } from "@meeting-assistant/capability";
import { Schema } from "effect";
import { OpenApi } from "effect/http-api";

import { HttpAuthentication } from "../identity/authentication.ts";
import { MeetingNotFoundError } from "../meetings/meeting.errors.ts";
import { MeetingId } from "../meetings/meeting.ts";
import { NoTranscriptError, TranscriptNotReadyError } from "./transcript.errors.ts";
import { GetTranscriptResult, TranscriptDelivery, TranscriptFormat } from "./transcript.ts";

export const GetTranscript = defineContract("getTranscript", {
  title: "Get a transcript",
  description:
    "Get the Transcript of a Meeting as md (Markdown with speaker names), vtt (WebVTT captions) or json (every Segment with its speaker, start and end in milliseconds since the recording started). Pass the Meeting id from sendBot or listMeetings. A Transcript of up to about 60 KB comes back inline; a longer one, or any with delivery link, comes back as a download link that works for 15 minutes without signing in, so fetch it with a shell to save it as a file. Fails with TranscriptNotReadyError while the Notetaker is still recording or transcribing, and with NoTranscriptError when the Notetaker ended without one, with the reason.",
  input: Schema.Struct({
    meetingId: MeetingId,
    format: TranscriptFormat,
    delivery: Schema.optional(TranscriptDelivery),
  }),
  output: GetTranscriptResult,
  failure: Schema.Union([MeetingNotFoundError, TranscriptNotReadyError, NoTranscriptError]),
  annotations: { readOnly: true, idempotent: true },
  http: { method: "GET", path: "/:meetingId" },
});

export const TranscriptsContracts = [GetTranscript] as const;

export class TranscriptsHttpApi extends toHttpApiGroup("transcripts", TranscriptsContracts)
  .middleware(HttpAuthentication)
  .prefix("/api/transcripts")
  .annotateMerge(OpenApi.annotations({ title: "Transcripts" })) {}

export const TranscriptsToolkit = toToolkit(TranscriptsContracts);
