import { Schema } from "effect";

import { UserId } from "../identity/user.ts";

export const MeetingId = Schema.String.check(Schema.isUUID()).pipe(Schema.brand("MeetingId"));

export type MeetingId = typeof MeetingId.Type;

export const BotSessionId = Schema.String.check(Schema.isUUID()).pipe(Schema.brand("BotSessionId"));

export type BotSessionId = typeof BotSessionId.Type;

export const Platform = Schema.Literals(["teams", "meet"]);

export type Platform = typeof Platform.Type;

const GOOGLE_MEET_LINK = /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}(?:[?#]\S*)?$/;

const TEAMS_LINKS: ReadonlyArray<RegExp> = [
  /^https:\/\/teams\.microsoft\.com\/l\/meetup-join\/\S+$/,
  /^https:\/\/teams\.microsoft\.com\/meet\/\d+(?:\?\S*)?$/,
];

const isMeetingLink = Schema.makeFilter<string>(
  (link) =>
    GOOGLE_MEET_LINK.test(link) ||
    TEAMS_LINKS.some((pattern) => pattern.test(link)) ||
    "Paste a Microsoft Teams or Google Meet join link.",
);

export const MeetingLink = Schema.Trimmed.check(isMeetingLink).pipe(Schema.brand("MeetingLink"));

export type MeetingLink = typeof MeetingLink.Type;

export const platformOf = (link: MeetingLink): Platform =>
  GOOGLE_MEET_LINK.test(link) ? "meet" : "teams";

export const BotSessionState = Schema.Literals([
  "scheduled",
  "starting",
  "in_lobby",
  "recording",
  "processing",
  "done",
  "not_admitted",
  "failed",
  "cancelled",
]);

export type BotSessionState = typeof BotSessionState.Type;

export const HistoryReason = Schema.Literals([
  "sent",
  "rescheduled",
  "bot_started",
  "lobby_reached",
  "admitted",
  "container_lost",
  "rejoined",
  "left_alone",
  "meeting_ended",
  "record_limit",
  "stop_requested",
  "lobby_timeout",
  "denied",
  "join_failed",
  "restart_limit",
  "empty_recording",
  "cancelled_by_owner",
  "transcribed",
  "transcription_failed",
  "transcription_timeout",
  "calendar_scheduled",
  "calendar_updated",
  "meeting_cancelled",
  "no_longer_a_meeting",
  "skipped",
  "bot_policy",
]);

export type HistoryReason = typeof HistoryReason.Type;

export class HistoryEntry extends Schema.Class<HistoryEntry, { readonly brand: unique symbol }>(
  "HistoryEntry",
)({
  at: Schema.DateTimeUtcFromString,
  state: BotSessionState,
  reason: HistoryReason,
  text: Schema.String,
}) {}

export class BotSessionView extends Schema.Class<BotSessionView, { readonly brand: unique symbol }>(
  "BotSessionView",
)({
  id: BotSessionId,
  state: BotSessionState,
  notetakerName: Schema.String,
  scheduledFor: Schema.DateTimeUtcFromString,
  recordingStartedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  endedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  history: Schema.Array(HistoryEntry),
}) {}

export class Share extends Schema.Class<Share, { readonly brand: unique symbol }>("Share")({
  userId: UserId,
  name: Schema.String,
  email: Schema.String,
}) {}

export const MemberEmail = Schema.Trimmed.check(Schema.isNonEmpty());

export const MeetingSource = Schema.Literals(["calendar", "ad_hoc"]);

export type MeetingSource = typeof MeetingSource.Type;

export class Meeting extends Schema.Class<Meeting, { readonly brand: unique symbol }>("Meeting")({
  id: MeetingId,
  source: MeetingSource,
  title: Schema.NullOr(Schema.String),
  link: MeetingLink,
  platform: Platform,
  startsAt: Schema.DateTimeUtcFromString,
  endsAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  ownerId: UserId,
  sharedWith: Schema.Array(Share),
  botSessions: Schema.Array(BotSessionView),
  summary: Schema.String,
}) {}

export class MeetingSummary extends Schema.Class<MeetingSummary, { readonly brand: unique symbol }>(
  "MeetingSummary",
)({
  id: MeetingId,
  source: MeetingSource,
  title: Schema.NullOr(Schema.String),
  platform: Platform,
  startsAt: Schema.DateTimeUtcFromString,
  state: Schema.NullOr(BotSessionState),
  summary: Schema.String,
}) {}

export class MeetingDeletion extends Schema.Class<
  MeetingDeletion,
  { readonly brand: unique symbol }
>("MeetingDeletion")({
  id: MeetingId,
  deleted: Schema.Boolean,
}) {}

export const MeetingRangeInput = Schema.Struct({
  from: Schema.optional(Schema.DateTimeUtcFromString),
  to: Schema.optional(Schema.DateTimeUtcFromString),
});

export type MeetingRangeInput = typeof MeetingRangeInput.Type;
