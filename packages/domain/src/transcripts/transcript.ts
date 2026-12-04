import { Schema } from "effect";

import { MeetingId } from "../meetings/meeting.ts";

export const TRANSCRIPT_INLINE_MAX_BYTES = 60_000;

export const TranscriptId = Schema.String.check(Schema.isUUID()).pipe(Schema.brand("TranscriptId"));

export type TranscriptId = typeof TranscriptId.Type;

export const TranscriptFormat = Schema.Literals(["md", "vtt", "json"]);

export type TranscriptFormat = typeof TranscriptFormat.Type;

export const TranscriptDelivery = Schema.Literals(["auto", "inline", "link"]);

export type TranscriptDelivery = typeof TranscriptDelivery.Type;

const Milliseconds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export class Segment extends Schema.Class<Segment, { readonly brand: unique symbol }>("Segment")({
  speaker: Schema.String,
  startMs: Milliseconds,
  endMs: Milliseconds,
  text: Schema.String,
}) {}

export class TranscriptDocument extends Schema.Class<
  TranscriptDocument,
  { readonly brand: unique symbol }
>("TranscriptDocument")({
  meetingId: MeetingId,
  recordingStartedAt: Schema.DateTimeUtcFromString,
  speakers: Schema.Array(Schema.String),
  segments: Schema.Array(Segment),
}) {}

export const GetTranscriptResult = Schema.TaggedUnion({
  Inline: {
    format: TranscriptFormat,
    content: Schema.String,
    segmentCount: Schema.Int,
  },
  Link: {
    format: TranscriptFormat,
    url: Schema.String,
    expiresAt: Schema.DateTimeUtcFromString,
    bytes: Schema.Int,
  },
});

export type GetTranscriptResult = typeof GetTranscriptResult.Type;

export const SEARCH_LIMIT_DEFAULT = 20;

export const SEARCH_LIMIT_MAX = 50;

const hasAWord = (refusal: string) =>
  Schema.makeFilter<string>((text) => /[\p{L}\p{N}]/u.test(text) || refusal);

export const SearchQuery = Schema.String.check(
  hasAWord(
    "Pass at least one word to search for, such as a name, a client or a topic. An empty search finds nothing.",
  ),
).pipe(Schema.brand("SearchQuery"));

export type SearchQuery = typeof SearchQuery.Type;

export const SpeakerFilter = Schema.String.check(
  hasAWord("Pass a Speaker's name, or leave speaker out to search every Speaker."),
);

export const SearchLimit = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: SEARCH_LIMIT_MAX }),
);

export const SearchTranscriptsInput = Schema.Struct({
  query: SearchQuery,
  from: Schema.optional(Schema.DateTimeUtcFromString),
  to: Schema.optional(Schema.DateTimeUtcFromString),
  speaker: Schema.optional(SpeakerFilter),
  limit: Schema.optional(SearchLimit),
});

export type SearchTranscriptsInput = typeof SearchTranscriptsInput.Type;

export class SegmentMatch extends Schema.Class<SegmentMatch, { readonly brand: unique symbol }>(
  "SegmentMatch",
)({
  meetingId: MeetingId,
  meetingTitle: Schema.NullOr(Schema.String),
  speaker: Schema.String,
  at: Schema.DateTimeUtcFromString,
  startMs: Milliseconds,
  snippet: Schema.String,
}) {}

export class SearchTranscriptsResult extends Schema.Class<
  SearchTranscriptsResult,
  { readonly brand: unique symbol }
>("SearchTranscriptsResult")({
  matches: Schema.Array(SegmentMatch),
  more: Schema.Boolean,
}) {}
