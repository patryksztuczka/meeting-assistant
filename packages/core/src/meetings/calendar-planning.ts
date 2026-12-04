import type { UserId } from "@meeting-assistant/domain/identity/user";
import { MeetingLink, platformOf } from "@meeting-assistant/domain/meetings/meeting";
import type { HistoryReason } from "@meeting-assistant/domain/meetings/meeting";
import { Array as Arr, DateTime, Option, Order, Schema } from "effect";

import type {
  CalendarEventCopy,
  CalendarEventData,
  CalendarEventGroup,
  EventResponse,
} from "../calendar/index.ts";
import type { MemberRecord, OrganizationSnapshot } from "../organization/index.ts";
import { isEnded } from "./bot-session-machine.ts";
import { CalendarPlan } from "./calendar-plan.ts";
import type { MeetingStanding, PlanInput, PlannedStanding } from "./calendar-plan.ts";
import type { CalendarPlanState, PlanBasis, StoredCalendarMeeting } from "./meeting.store.ts";
import { notetakerChatMessage, notetakerName } from "./notetaker-name.ts";

const URL_IN_TEXT = /https:\/\/[^\s<>"']+/gu;

const TRAILING_PUNCTUATION = /[.,;:!?)\]]+$/u;

const isMeetingLink = Schema.is(MeetingLink);

const linksIn = (text: string): ReadonlyArray<string> =>
  Array.from(text.matchAll(URL_IN_TEXT), ([url]) => url.replace(TRAILING_PUNCTUATION, ""));

const firstMeetingLink = (candidates: ReadonlyArray<string>): Option.Option<MeetingLink> =>
  Option.fromUndefinedOr(candidates.map((candidate) => candidate.trim()).find(isMeetingLink));

export const meetingLinkOf = (copy: CalendarEventData): Option.Option<MeetingLink> =>
  firstMeetingLink(Option.toArray(copy.onlineMeetingUrl)).pipe(
    Option.orElse(() =>
      firstMeetingLink(Option.match(copy.location, { onNone: () => [], onSome: linksIn })),
    ),
    Option.orElse(() => firstMeetingLink(copy.bodyUrls)),
  );

interface MemberAttendee {
  readonly member: MemberRecord;
  readonly organizer: boolean;
  readonly response: EventResponse;
  readonly respondedAt: Option.Option<DateTime.Utc>;
}

const byMemberId = Order.mapInput(Order.String, (copy: CalendarEventCopy) => copy.memberId);

const byAddress = Order.mapInput(Order.String, (attendee: MemberAttendee) =>
  attendee.member.email.toLowerCase(),
);

const byResponseTime = Order.mapInput(
  Option.makeOrder(DateTime.Order),
  (attendee: MemberAttendee) => attendee.respondedAt,
);

const answeredFirst = Order.combine(
  Order.mapInput(Order.Boolean, (attendee: MemberAttendee) => Option.isNone(attendee.respondedAt)),
  byResponseTime,
);

const newestFirst = Order.combine(
  Order.flip(Order.mapInput(DateTime.Order, (copy: CalendarEventCopy) => copy.lastModifiedAt)),
  byMemberId,
);

const authoritativeCopy = (
  copies: Arr.NonEmptyReadonlyArray<CalendarEventCopy>,
): CalendarEventCopy =>
  copies.find((copy) => copy.isOrganizer) ?? Arr.headNonEmpty(Arr.sort(copies, newestFirst));

export const addressBook = (members: ReadonlyArray<MemberRecord>) => {
  const byAddressKey = new Map<string, MemberRecord>();

  for (const member of members) {
    for (const address of [member.email, ...member.addresses]) {
      byAddressKey.set(address.toLowerCase(), member);
    }
  }

  return (address: string): Option.Option<MemberRecord> =>
    Option.fromUndefinedOr(byAddressKey.get(address.toLowerCase()));
};

const currentCopies = (
  group: CalendarEventGroup,
  organization: OrganizationSnapshot,
): ReadonlyArray<CalendarEventCopy> => {
  const memberIds = new Set(organization.members.map((member) => member.userId));

  return Arr.sort(
    group.copies.filter((copy) => memberIds.has(copy.memberId)),
    byMemberId,
  );
};

const memberAttendees = (
  copies: ReadonlyArray<CalendarEventCopy>,
  main: CalendarEventCopy,
  organization: OrganizationSnapshot,
): ReadonlyArray<MemberAttendee> => {
  const memberWithAddress = addressBook(organization.members);
  const byId = new Map(organization.members.map((member) => [member.userId, member]));

  const organizerId = Option.map(
    Option.flatMap(main.organizer, (organizer) => memberWithAddress(organizer.address)),
    (member) => member.userId,
  );

  const attendees = new Map<UserId, MemberAttendee>();

  for (const copy of copies) {
    const member = byId.get(copy.memberId);

    if (member !== undefined) {
      attendees.set(member.userId, {
        member,
        organizer: copy.isOrganizer || Option.contains(organizerId, member.userId),
        response: copy.isOrganizer ? "organizer" : copy.response,
        respondedAt: copy.respondedAt,
      });
    }
  }

  for (const attendee of main.attendees) {
    const member = memberWithAddress(attendee.address);

    if (Option.isSome(member) && !attendees.has(member.value.userId)) {
      attendees.set(member.value.userId, {
        member: member.value,
        organizer: Option.contains(organizerId, member.value.userId),
        response: attendee.response,
        respondedAt: attendee.respondedAt,
      });
    }
  }

  if (Option.isSome(organizerId) && !attendees.has(organizerId.value)) {
    const member = byId.get(organizerId.value);

    if (member !== undefined) {
      attendees.set(member.userId, {
        member,
        organizer: true,
        response: "organizer",
        respondedAt: Option.none(),
      });
    }
  }

  return Arr.sort(attendees.values(), byAddress);
};

const ownerOf = (attendees: ReadonlyArray<MemberAttendee>): Option.Option<MemberAttendee> =>
  Arr.findFirst(attendees, (attendee) => attendee.organizer).pipe(
    Option.orElse(() =>
      Arr.head(
        Arr.sort(
          attendees.filter((attendee) => attendee.response === "accepted"),
          Order.combine(answeredFirst, byAddress),
        ),
      ),
    ),
    Option.orElse(() => Arr.findFirst(attendees, (attendee) => attendee.response !== "declined")),
  );

const standingFor = (
  main: CalendarEventCopy,
  owner: MemberAttendee,
  { organization, botPolicies, skippedBy }: PlanInput,
): PlannedStanding => {
  if (main.cancelled) {
    return "cancelled";
  }

  if (skippedBy.has(owner.member.userId)) {
    return "skipped";
  }

  const botPolicy = botPolicies.get(owner.member.userId) ?? organization.policy.defaultBotPolicy;

  switch (botPolicy) {
    case "all":
      return "attend";
    case "organized_by_me":
      return owner.organizer ? "attend" : "bot_policy";
    case "none":
      return "bot_policy";
  }
};

const notAMeeting = (reason: Extract<CalendarPlan, { _tag: "NotAMeeting" }>["reason"]) =>
  CalendarPlan.cases.NotAMeeting.make({ reason });

export const planMeeting = (input: PlanInput): CalendarPlan => {
  const { group, organization } = input;
  const copies = currentCopies(group, organization);

  if (!Arr.isReadonlyArrayNonEmpty(copies)) {
    return notAMeeting("no_copies");
  }

  if (copies.some((copy) => copy.isPrivate)) {
    return notAMeeting("private");
  }

  const main = authoritativeCopy(copies);
  const link = Arr.findFirst([main, ...copies], meetingLinkOf);

  if (Option.isNone(link)) {
    return notAMeeting("no_meeting_link");
  }

  const attendees = memberAttendees(copies, main, organization);
  const owner = ownerOf(attendees);

  if (Option.isNone(owner)) {
    return notAMeeting("no_owner");
  }

  const ownerName = owner.value.member.name;

  return CalendarPlan.cases.CalendarMeeting.make({
    startsAt: main.startsAt,
    endsAt: main.endsAt,
    link: link.value,
    platform: platformOf(link.value),
    title: main.subject,
    occurrence: main.kind !== "single",
    organizer: main.organizer,
    ownerId: owner.value.member.userId,
    notetakerName: notetakerName(organization.policy.notetakerNameTemplate, ownerName),
    chatMessage: notetakerChatMessage(ownerName),
    attendees: Arr.sort(
      attendees.map(({ member, organizer, response }) => ({
        userId: member.userId,
        role: organizer ? ("organizer" as const) : ("attendee" as const),
        response,
      })),
      Order.mapInput(Order.String, (attendee: { readonly userId: UserId }) => attendee.userId),
    ),
    standing: standingFor(main, owner.value, input),
  });
};

export const membersInvolved = (
  group: CalendarEventGroup,
  organization: OrganizationSnapshot,
): ReadonlyArray<UserId> => {
  const copies = currentCopies(group, organization);

  if (!Arr.isReadonlyArrayNonEmpty(copies)) {
    return [];
  }

  return memberAttendees(copies, authoritativeCopy(copies), organization).map(
    ({ member }) => member.userId,
  );
};

export const standingOf = (plan: CalendarPlan): MeetingStanding =>
  CalendarPlan.match(plan, {
    NotAMeeting: ({ reason }) => (reason === "no_copies" ? "cancelled" : "no_longer_a_meeting"),
    CalendarMeeting: ({ standing }) => standing,
  });

const CALENDAR_CANCELLATIONS: ReadonlyArray<HistoryReason> = [
  "meeting_cancelled",
  "no_longer_a_meeting",
  "skipped",
  "bot_policy",
];

export const isFrozen = (meeting: StoredCalendarMeeting): boolean =>
  Option.exists(meeting.latestBotSession, (session) => Option.isSome(session.recordingStartedAt));

export const needsBotSession = (
  plan: CalendarPlan,
  stored: Option.Option<StoredCalendarMeeting>,
  now: DateTime.Utc,
): boolean => {
  if (
    !CalendarPlan.guards.CalendarMeeting(plan) ||
    plan.standing !== "attend" ||
    !DateTime.isGreaterThan(plan.endsAt, now)
  ) {
    return false;
  }

  const meeting = Option.getOrNull(stored);
  const latest = Option.flatMap(stored, (found) => found.latestBotSession);

  if (meeting === null || Option.isNone(latest)) {
    return true;
  }

  const { state, reason } = latest.value;

  if (!isEnded(state)) {
    return false;
  }

  switch (state) {
    case "cancelled":
      return CALENDAR_CANCELLATIONS.includes(reason);
    case "not_admitted":
    case "failed":
      return DateTime.isGreaterThan(plan.startsAt, meeting.startsAt);
    default:
      return false;
  }
};

const sameBasis = (left: PlanBasis, right: PlanBasis): boolean =>
  left.calendarRevision === right.calendarRevision &&
  left.organizationVersion === right.organizationVersion;

const holds = (meeting: Option.Option<StoredCalendarMeeting>, plan: CalendarPlan): boolean =>
  CalendarPlan.match(plan, {
    NotAMeeting: () =>
      Option.match(meeting, {
        onNone: () => true,
        onSome: (stored) => stored.standing === standingOf(plan),
      }),
    CalendarMeeting: (planned) =>
      Option.exists(
        meeting,
        (stored) =>
          stored.ownerId === planned.ownerId &&
          DateTime.Equivalence(stored.startsAt, planned.startsAt) &&
          DateTime.Equivalence(stored.endsAt, planned.endsAt) &&
          stored.link === planned.link &&
          stored.standing === planned.standing &&
          stored.notetakerName === planned.notetakerName &&
          stored.chatMessage === planned.chatMessage,
      ),
  });

export const isApplied = (
  state: Option.Option<CalendarPlanState>,
  basis: PlanBasis,
  plan: CalendarPlan,
): boolean =>
  Option.exists(state, (stored) => sameBasis(stored.basis, basis) && holds(stored.meeting, plan));
