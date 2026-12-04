import { UserId } from "@meeting-assistant/domain/identity/user";
import { MeetingLink, Platform } from "@meeting-assistant/domain/meetings/meeting";
import type { BotPolicy } from "@meeting-assistant/domain/organization/organization";
import { Schema } from "effect";

import { EventPerson, EventResponse } from "../calendar/index.ts";
import type { CalendarEventGroup } from "../calendar/index.ts";
import type { OrganizationSnapshot } from "../organization/index.ts";

export const MeetingStanding = Schema.Literals([
  "attend",
  "cancelled",
  "no_longer_a_meeting",
  "skipped",
  "bot_policy",
]);

export type MeetingStanding = typeof MeetingStanding.Type;

export const PlannedStanding = MeetingStanding.pick([
  "attend",
  "cancelled",
  "skipped",
  "bot_policy",
]);

export type PlannedStanding = typeof PlannedStanding.Type;

export const NotAMeetingReason = Schema.Literals([
  "no_copies",
  "no_meeting_link",
  "no_owner",
  "private",
]);

export type NotAMeetingReason = typeof NotAMeetingReason.Type;

export const PlannedAttendee = Schema.Struct({
  userId: UserId,
  role: Schema.Literals(["organizer", "attendee"]),
  response: EventResponse,
});

export type PlannedAttendee = typeof PlannedAttendee.Type;

export const CalendarPlan = Schema.TaggedUnion({
  NotAMeeting: { reason: NotAMeetingReason },
  CalendarMeeting: {
    startsAt: Schema.DateTimeUtc,
    endsAt: Schema.DateTimeUtc,
    link: MeetingLink,
    platform: Platform,
    title: Schema.Option(Schema.String),
    occurrence: Schema.Boolean,
    organizer: Schema.Option(EventPerson),
    ownerId: UserId,
    notetakerName: Schema.String,
    chatMessage: Schema.String,
    attendees: Schema.Array(PlannedAttendee),
    standing: PlannedStanding,
  },
});

export type CalendarPlan = typeof CalendarPlan.Type;

export interface PlanInput {
  readonly group: CalendarEventGroup;
  readonly organization: OrganizationSnapshot;
  readonly botPolicies: ReadonlyMap<UserId, BotPolicy>;
  readonly skippedBy: ReadonlySet<UserId>;
}
