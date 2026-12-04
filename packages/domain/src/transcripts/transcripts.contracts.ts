import { defineContract, toHttpApiGroup, toToolkit } from "@meeting-assistant/capability";
import { Schema } from "effect";
import { OpenApi } from "effect/http-api";

import { HttpAuthentication } from "../identity/authentication.ts";
import { MeetingNotFoundError } from "../meetings/meeting.errors.ts";
import { MeetingId } from "../meetings/meeting.ts";
import { NoTranscriptError, TranscriptNotReadyError } from "./transcript.errors.ts";
import {
  GetTranscriptResult,
  SEARCH_LIMIT_DEFAULT,
  SEARCH_LIMIT_MAX,
  SearchTranscriptsInput,
  SearchTranscriptsResult,
  TranscriptDelivery,
  TranscriptFormat,
} from "./transcript.ts";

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

export const SearchTranscripts = defineContract("searchTranscripts", {
  title: "Search transcripts",
  description: `Find what was said across the Transcripts of every Meeting the signed-in User may read: the ones they own, were invited to and did not decline, or that were shared with them. Returns matching Segments, newest first, each with the Meeting id and title, the speaker, when it was said (at, and startMs since the recording started) and a snippet with the matched words in **bold**. Letter case and Polish diacritics do not matter: zazolc finds Zażółć. Words match whole, without stemming, so for a Polish word also try its other forms with or, for example "spotkanie or spotkania or spotkaniu". Every word must appear in the same Segment; wrap words in quotes to match a phrase, and put - before a word to exclude it. from and to limit when the Segment was said (from inclusive, to exclusive). speaker keeps Segments whose speaker name contains all its words. At most limit matches come back (default ${SEARCH_LIMIT_DEFAULT}, at most ${SEARCH_LIMIT_MAX}); more is true when there were others, so narrow the search or the dates. A snippet is only part of a Segment: call getTranscript with the Meeting id for the full text before you quote or summarise it.`,
  input: SearchTranscriptsInput,
  output: SearchTranscriptsResult,
  failure: Schema.Never,
  annotations: { readOnly: true, idempotent: true },
  http: { method: "GET", path: "/search" },
});

export const TranscriptsContracts = [GetTranscript, SearchTranscripts] as const;

export class TranscriptsHttpApi extends toHttpApiGroup("transcripts", TranscriptsContracts)
  .middleware(HttpAuthentication)
  .prefix("/api/transcripts")
  .annotateMerge(OpenApi.annotations({ title: "Transcripts" })) {}

export const TranscriptsToolkit = toToolkit(TranscriptsContracts);
