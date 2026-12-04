import { assert, describe, it } from "@effect/vitest";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { BotSessionId, MeetingId, MeetingLink } from "@meeting-assistant/domain/meetings/meeting";
import type { BotSessionState, HistoryReason } from "@meeting-assistant/domain/meetings/meeting";
import { OrganizationPolicy } from "@meeting-assistant/domain/organization/organization";
import type { BotPolicy } from "@meeting-assistant/domain/organization/organization";
import { DateTime, Option, Schema } from "effect";

import { GraphEventId, ICalUId } from "../calendar/index.ts";
import type { CalendarEventCopy, EventAttendee, EventResponse } from "../calendar/index.ts";
import { defaultOrganizationPolicy } from "../organization/index.ts";
import type { MemberRecord, OrganizationSnapshot } from "../organization/index.ts";
import { CalendarPlan } from "./calendar-plan.ts";
import type { PlanInput } from "./calendar-plan.ts";
import {
  isApplied,
  isFrozen,
  meetingLinkOf,
  membersInvolved,
  needsBotSession,
  planMeeting,
  standingOf,
} from "./calendar-planning.ts";
import type { StoredCalendarMeeting } from "./meeting.store.ts";

const at = (time: string) => DateTime.makeUnsafe(`2026-12-04T${time}:00.000Z`);

const member = (id: string, name: string, email: string, aliases: ReadonlyArray<string> = []) =>
  ({
    userId: UserId.make(id),
    objectId: Option.none(),
    name,
    email,
    addresses: [email, ...aliases],
    isAdmin: false,
  }) satisfies MemberRecord;

const ana = member("user-ana", "Ana Smith", "ana@contoso.example", ["ana.smith@contoso.example"]);

const ben = member("user-ben", "Ben Ito", "ben@contoso.example");

const cy = member("user-cy", "Cy Park", "cy@contoso.example");

const zoe = { name: "Zoe Partner", address: "zoe@partner.example" };

const organization = (overrides: Partial<OrganizationSnapshot> = {}): OrganizationSnapshot => ({
  version: 4,
  policy: defaultOrganizationPolicy,
  connection: Option.none(),
  members: [ana, ben, cy],
  ...overrides,
});

const teamsJoinUrl =
  "https://teams.microsoft.com/l/meetup-join/19%3ameeting_NjA2%40thread.v2/0?context=%7b%7d";

const meetLink = "https://meet.google.com/abc-defg-hij";

const iCalUId = ICalUId.make("040000008200E00074C5B7101A82E00800000000F0C9F3");

const attendee = (
  person: MemberRecord | typeof zoe,
  response: EventResponse,
  respondedAt?: string,
): EventAttendee => ({
  name: person.name,
  address: "email" in person ? person.email : person.address,
  kind: "required",
  response,
  respondedAt: Option.map(Option.fromUndefinedOr(respondedAt), at),
});

const copyOf = (
  holder: MemberRecord,
  overrides: Partial<CalendarEventCopy> = {},
): CalendarEventCopy => ({
  memberId: holder.userId,
  graphEventId: GraphEventId.make(`AAMk-${holder.userId}`),
  iCalUId,
  kind: "single",
  seriesMasterId: Option.none(),
  subject: Option.some("Roadmap review"),
  startsAt: at("10:00"),
  endsAt: at("10:30"),
  allDay: false,
  cancelled: false,
  isPrivate: false,
  organizer: Option.some({ name: ana.name, address: ana.email }),
  isOrganizer: false,
  response: "accepted",
  respondedAt: Option.none(),
  attendees: [],
  onlineMeetingUrl: Option.none(),
  location: Option.none(),
  bodyUrls: [],
  lastModifiedAt: at("08:00"),
  ...overrides,
});

const internalTeams = (overrides: Partial<CalendarEventCopy> = {}) => {
  const shared = {
    onlineMeetingUrl: Option.some(teamsJoinUrl),
    attendees: [attendee(ben, "accepted", "08:10"), attendee(cy, "tentative", "08:20")],
    ...overrides,
  };

  return [
    copyOf(ana, { ...shared, isOrganizer: true, response: "organizer" }),
    copyOf(ben, { ...shared, response: "accepted", respondedAt: Option.some(at("08:10")) }),
    copyOf(cy, { ...shared, response: "tentative", respondedAt: Option.some(at("08:20")) }),
  ];
};

const externalMeet = (benAt: string, cyAt: string) => {
  const shared = {
    organizer: Option.some(zoe),
    location: Option.some(`Google Meet: ${meetLink}.`),
    attendees: [attendee(ben, "accepted", benAt), attendee(cy, "accepted", cyAt)],
  };

  return [
    copyOf(ben, { ...shared, respondedAt: Option.some(at(benAt)) }),
    copyOf(cy, { ...shared, respondedAt: Option.some(at(cyAt)) }),
  ];
};

const plan = (
  copies: ReadonlyArray<CalendarEventCopy>,
  overrides: Partial<Omit<PlanInput, "group">> = {},
) =>
  planMeeting({
    group: { iCalUId, revision: 3, copies },
    organization: organization(),
    botPolicies: new Map(),
    skippedBy: new Set(),
    ...overrides,
  });

const meetingOf = (result: CalendarPlan) =>
  CalendarPlan.match(result, {
    NotAMeeting: ({ reason }) => assert.fail(`expected a Meeting, got no Meeting: ${reason}`),
    CalendarMeeting: (meeting) => meeting,
  });

const reasonOf = (result: CalendarPlan) =>
  CalendarPlan.match(result, {
    NotAMeeting: ({ reason }) => reason,
    CalendarMeeting: () => null,
  });

describe("meetingLinkOf", () => {
  const links = [
    {
      label: "the Teams join link of an online meeting",
      copy: copyOf(ana, { onlineMeetingUrl: Option.some(teamsJoinUrl) }),
      link: teamsJoinUrl,
    },
    {
      label: "a short Teams link in the body",
      copy: copyOf(ana, {
        bodyUrls: [
          "https://contoso.example/agenda",
          "https://teams.microsoft.com/meet/4387520962?p=Xc9Rk2",
        ],
      }),
      link: "https://teams.microsoft.com/meet/4387520962?p=Xc9Rk2",
    },
    {
      label: "a Meet link in the location",
      copy: copyOf(ana, { location: Option.some(`Join on Google Meet (${meetLink})`) }),
      link: meetLink,
    },
    {
      label: "a Meet link in the body",
      copy: copyOf(ana, { bodyUrls: [meetLink] }),
      link: meetLink,
    },
    {
      label: "the location when the online meeting link is not one a Notetaker can open",
      copy: copyOf(ana, {
        onlineMeetingUrl: Option.some("https://teams.live.com/meet/9381"),
        location: Option.some(meetLink),
      }),
      link: meetLink,
    },
  ];

  for (const { label, copy, link } of links) {
    it(`finds ${label}`, () => {
      assert.deepStrictEqual(meetingLinkOf(copy), Option.some(MeetingLink.make(link)));
    });
  }

  it("finds nothing in a Zoom invitation", () => {
    const zoom = copyOf(ana, {
      location: Option.some("https://contoso.zoom.us/j/9876543210"),
      bodyUrls: ["https://contoso.zoom.us/j/9876543210"],
    });

    assert.isTrue(Option.isNone(meetingLinkOf(zoom)));
  });
});

describe("planMeeting: which Calendar Events become Meetings", () => {
  it("makes one Meeting of an internal Teams meeting with three Members, named after the Organizer", () => {
    const meeting = meetingOf(plan(internalTeams()));

    assert.deepStrictEqual(
      {
        ownerId: meeting.ownerId,
        notetakerName: meeting.notetakerName,
        chatMessage: meeting.chatMessage,
        platform: meeting.platform,
        link: meeting.link,
        standing: meeting.standing,
        title: meeting.title,
        attendees: meeting.attendees,
      },
      {
        ownerId: ana.userId,
        notetakerName: "Ana Smith Notetaker",
        chatMessage: "Recording a transcript for Ana Smith",
        platform: "teams",
        link: MeetingLink.make(teamsJoinUrl),
        standing: "attend",
        title: Option.some("Roadmap review"),
        attendees: [
          { userId: ana.userId, role: "organizer", response: "organizer" },
          { userId: ben.userId, role: "attendee", response: "accepted" },
          { userId: cy.userId, role: "attendee", response: "tentative" },
        ],
      },
    );
  });

  it("makes no Meeting of a Calendar Event without a Meeting Link", () => {
    assert.strictEqual(
      reasonOf(plan(internalTeams({ onlineMeetingUrl: Option.none() }))),
      "no_meeting_link",
    );
  });

  it("makes no Meeting of a private Calendar Event", () => {
    assert.strictEqual(reasonOf(plan(internalTeams({ isPrivate: true }))), "private");
  });

  it("makes no Meeting when one Member marked their copy private", () => {
    const [organizerCopy, benCopy, cyCopy] = internalTeams();

    assert.isDefined(organizerCopy);
    assert.isDefined(benCopy);
    assert.isDefined(cyCopy);
    assert.strictEqual(
      reasonOf(plan([organizerCopy, { ...benCopy, isPrivate: true }, cyCopy])),
      "private",
    );
  });

  it("calls a Meeting off when no Member's calendar holds it any more", () => {
    assert.strictEqual(reasonOf(plan([])), "no_copies");
  });

  it("ignores copies in the calendars of people who left the Organization", () => {
    assert.strictEqual(
      reasonOf(plan(internalTeams(), { organization: organization({ members: [] }) })),
      "no_copies",
    );
  });

  it("keeps the Meeting while another Member still holds a copy", () => {
    const [, benCopy] = internalTeams();

    assert.isDefined(benCopy);
    assert.strictEqual(meetingOf(plan([benCopy])).ownerId, ana.userId);
  });

  it("marks a cancelled Calendar Event's Meeting cancelled", () => {
    assert.strictEqual(meetingOf(plan(internalTeams({ cancelled: true }))).standing, "cancelled");
  });

  it("makes each Occurrence of a daily Series its own Meeting", () => {
    const occurrences = ["10:00", "10:00", "10:00"].map((time, day) =>
      planMeeting({
        group: {
          iCalUId: ICalUId.make(`040000008200E00074C5B7101A82E0080000000${day}`),
          revision: 1,
          copies: internalTeams({
            kind: "occurrence",
            startsAt: DateTime.makeUnsafe(`2026-12-0${4 + day}T${time}:00.000Z`),
            endsAt: DateTime.makeUnsafe(`2026-12-0${4 + day}T10:30:00.000Z`),
          }),
        },
        organization: organization(),
        botPolicies: new Map(),
        skippedBy: new Set(),
      }),
    );

    assert.deepStrictEqual(
      occurrences.map((occurrence) => {
        const meeting = meetingOf(occurrence);

        return [DateTime.formatIso(meeting.startsAt), meeting.occurrence, meeting.standing];
      }),
      [
        ["2026-12-04T10:00:00.000Z", true, "attend"],
        ["2026-12-05T10:00:00.000Z", true, "attend"],
        ["2026-12-06T10:00:00.000Z", true, "attend"],
      ],
    );
  });

  it("takes the start from the Organizer's copy", () => {
    const [organizerCopy, benCopy] = internalTeams();

    assert.isDefined(organizerCopy);
    assert.isDefined(benCopy);

    const stale = { ...benCopy, startsAt: at("09:00"), lastModifiedAt: at("09:30") };

    assert.strictEqual(
      DateTime.formatIso(meetingOf(plan([stale, organizerCopy])).startsAt),
      DateTime.formatIso(at("10:00")),
    );
  });

  it("takes the start from the newest copy when no Organizer's copy is synced", () => {
    const [benCopy, cyCopy] = externalMeet("08:10", "08:20");

    assert.isDefined(benCopy);
    assert.isDefined(cyCopy);

    const moved = { ...cyCopy, startsAt: at("11:00"), lastModifiedAt: at("09:30") };

    assert.strictEqual(
      DateTime.formatIso(meetingOf(plan([benCopy, moved])).startsAt),
      DateTime.formatIso(at("11:00")),
    );
  });

  it.prop(
    "plans the same Meeting whatever order the copies come in",
    [Schema.Array(Schema.Int)],
    ([keys]) => {
      const shared = {
        organizer: Option.some(zoe),
        location: Option.some(meetLink),
        attendees: [attendee(ben, "accepted", "08:10"), attendee(cy, "accepted", "08:10")],
      };

      const copies = [
        copyOf(ben, { ...shared, respondedAt: Option.some(at("08:10")) }),
        copyOf(cy, {
          ...shared,
          respondedAt: Option.some(at("08:10")),
          startsAt: at("11:00"),
          lastModifiedAt: at("09:00"),
        }),
        copyOf(ana, {
          ...shared,
          response: "tentative",
          startsAt: at("10:30"),
          lastModifiedAt: at("09:00"),
        }),
      ];

      const shuffled = copies
        .map((copy, index) => ({ copy, key: keys[index % Math.max(keys.length, 1)] ?? index }))
        .toSorted((left, right) => left.key - right.key)
        .map(({ copy }) => copy);

      assert.deepStrictEqual(plan(shuffled), plan(copies));

      return true;
    },
  );
});

describe("planMeeting: the Owner", () => {
  it("names the Notetaker of an external Google Meet invite after the first Member who accepted", () => {
    const meeting = meetingOf(plan(externalMeet("08:20", "08:10")));

    assert.deepStrictEqual(
      [meeting.ownerId, meeting.notetakerName, meeting.platform],
      [cy.userId, "Cy Park Notetaker", "meet"],
    );
  });

  it("orders Members who accepted at the same time by address", () => {
    assert.strictEqual(meetingOf(plan(externalMeet("08:10", "08:10"))).ownerId, ben.userId);
  });

  it("puts a Member who accepted without a time after those with one", () => {
    const [benCopy, cyCopy] = externalMeet("08:10", "08:20");

    assert.isDefined(benCopy);
    assert.isDefined(cyCopy);

    const untimed = { ...benCopy, respondedAt: Option.none() };

    assert.strictEqual(meetingOf(plan([untimed, cyCopy])).ownerId, cy.userId);
  });

  it("falls back to the first Member who has not declined, by address", () => {
    const [benCopy, cyCopy] = externalMeet("08:10", "08:20");

    assert.isDefined(benCopy);
    assert.isDefined(cyCopy);
    assert.strictEqual(
      meetingOf(
        plan([
          { ...benCopy, response: "declined" },
          { ...cyCopy, response: "not_responded", respondedAt: Option.none() },
        ]),
      ).ownerId,
      cy.userId,
    );
  });

  it("makes no Meeting when every Member declined", () => {
    const [benCopy, cyCopy] = externalMeet("08:10", "08:20");

    assert.isDefined(benCopy);
    assert.isDefined(cyCopy);
    assert.strictEqual(
      reasonOf(
        plan([
          { ...benCopy, response: "declined" },
          { ...cyCopy, response: "declined" },
        ]),
      ),
      "no_owner",
    );
  });

  it("finds a Member Organizer by any of their addresses when their copy is not synced", () => {
    const [, benCopy] = internalTeams({
      organizer: Option.some({ name: ana.name, address: "Ana.Smith@contoso.example" }),
    });

    assert.isDefined(benCopy);

    const meeting = meetingOf(plan([benCopy]));

    assert.strictEqual(meeting.ownerId, ana.userId);
    assert.deepStrictEqual(
      meeting.attendees.map(({ userId, role }) => [userId, role]),
      [
        [ana.userId, "organizer"],
        [ben.userId, "attendee"],
        [cy.userId, "attendee"],
      ],
    );
  });

  it("lists the Members a plan reads Bot Policies for", () => {
    assert.deepStrictEqual(
      membersInvolved(
        { iCalUId, revision: 1, copies: externalMeet("08:10", "08:20") },
        organization(),
      ),
      [ben.userId, cy.userId],
    );
  });
});

const policyWith = (defaultBotPolicy: BotPolicy) =>
  new OrganizationPolicy({
    defaultBotPolicy,
    notetakerNameTemplate: "{Owner} Notetaker",
    lobbyTimeoutMinutes: 30,
    aloneLimitMinutes: 2,
    recordLimitMinutes: 240,
    retentionDays: 365,
  });

describe("planMeeting: Bot Policy and Skip", () => {
  const cases: ReadonlyArray<{
    readonly own: BotPolicy | null;
    readonly fallback: BotPolicy;
    readonly organizes: boolean;
    readonly standing: "attend" | "bot_policy";
  }> = [
    { own: "all", fallback: "none", organizes: false, standing: "attend" },
    { own: "organized_by_me", fallback: "all", organizes: true, standing: "attend" },
    { own: "organized_by_me", fallback: "all", organizes: false, standing: "bot_policy" },
    { own: "none", fallback: "all", organizes: true, standing: "bot_policy" },
    { own: null, fallback: "all", organizes: false, standing: "attend" },
    { own: null, fallback: "organized_by_me", organizes: true, standing: "attend" },
    { own: null, fallback: "organized_by_me", organizes: false, standing: "bot_policy" },
    { own: null, fallback: "none", organizes: true, standing: "bot_policy" },
  ];

  for (const { own, fallback, organizes, standing } of cases) {
    const owner = organizes ? ana : cy;
    it(`${own ?? `the Default Bot Policy ${fallback}`} gives ${standing} when the Owner ${organizes ? "organizes" : "was invited"}`, () => {
      const copies = organizes ? internalTeams() : externalMeet("08:20", "08:10");

      const meeting = meetingOf(
        plan(copies, {
          organization: organization({
            policy: policyWith(fallback),
          }),
          botPolicies: own === null ? new Map() : new Map([[owner.userId, own]]),
        }),
      );

      assert.deepStrictEqual([meeting.ownerId, meeting.standing], [owner.userId, standing]);
    });
  }

  it("gives no Notetaker when the Organizer's Bot Policy is none", () => {
    const result = plan(internalTeams(), { botPolicies: new Map([[ana.userId, "none"]]) });

    assert.strictEqual(meetingOf(result).standing, "bot_policy");
    assert.isFalse(needsBotSession(result, Option.none(), at("08:00")));
  });

  it("reads only the Owner's Bot Policy", () => {
    const result = plan(internalTeams(), { botPolicies: new Map([[ben.userId, "none"]]) });

    assert.strictEqual(meetingOf(result).standing, "attend");
  });

  it("skips a Meeting the Owner skipped", () => {
    assert.strictEqual(
      meetingOf(plan(internalTeams(), { skippedBy: new Set([ana.userId]) })).standing,
      "skipped",
    );
  });

  it("ignores a Skip by a Member who is not the Owner", () => {
    assert.strictEqual(
      meetingOf(plan(internalTeams(), { skippedBy: new Set([ben.userId]) })).standing,
      "attend",
    );
  });
});

const stored = (
  overrides: Partial<StoredCalendarMeeting> = {},
  latest?: { state: BotSessionState; reason: HistoryReason; recordedAt?: string },
): StoredCalendarMeeting => ({
  meetingId: MeetingId.make("1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f"),
  ownerId: ana.userId,
  startsAt: at("10:00"),
  endsAt: at("10:30"),
  link: MeetingLink.make(teamsJoinUrl),
  standing: "attend",
  notetakerName: "Ana Smith Notetaker",
  chatMessage: "Recording a transcript for Ana Smith",
  latestBotSession: Option.map(Option.fromUndefinedOr(latest), ({ state, reason, recordedAt }) => ({
    id: BotSessionId.make("8a5f1c9e-3b2d-4e7f-9a1b-2c3d4e5f6a7b"),
    state,
    reason,
    recordingStartedAt: Option.map(Option.fromUndefinedOr(recordedAt), at),
  })),
  ...overrides,
});

describe("needsBotSession", () => {
  const at10 = plan(internalTeams());
  const at11 = plan(internalTeams({ startsAt: at("11:00"), endsAt: at("11:30") }));

  const cases = [
    { label: "a new Meeting", plan: at10, meeting: Option.none(), needs: true },
    {
      label: "a Meeting with a scheduled Bot Session",
      plan: at11,
      meeting: Option.some(stored({}, { state: "scheduled", reason: "calendar_scheduled" })),
      needs: false,
    },
    {
      label: "a Meeting whose last Bot Session was not admitted, moved later",
      plan: at11,
      meeting: Option.some(stored({}, { state: "not_admitted", reason: "lobby_timeout" })),
      needs: true,
    },
    {
      label: "a Meeting whose last Bot Session was not admitted, not moved",
      plan: at10,
      meeting: Option.some(stored({}, { state: "not_admitted", reason: "lobby_timeout" })),
      needs: false,
    },
    {
      label: "a Meeting whose last Bot Session failed, moved later",
      plan: at11,
      meeting: Option.some(stored({}, { state: "failed", reason: "join_failed" })),
      needs: true,
    },
    {
      label: "a Meeting whose last Bot Session failed, moved earlier",
      plan: plan(internalTeams({ startsAt: at("09:45") })),
      meeting: Option.some(stored({}, { state: "failed", reason: "join_failed" })),
      needs: false,
    },
    {
      label: "a Meeting whose last Bot Session is done, moved later",
      plan: at11,
      meeting: Option.some(
        stored({}, { state: "done", reason: "transcribed", recordedAt: "10:01" }),
      ),
      needs: false,
    },
    {
      label: "a Meeting whose Owner cancelled the Notetaker, moved later",
      plan: at11,
      meeting: Option.some(stored({}, { state: "cancelled", reason: "cancelled_by_owner" })),
      needs: false,
    },
    {
      label: "a Meeting the calendar called off and brought back",
      plan: at10,
      meeting: Option.some(
        stored({ standing: "cancelled" }, { state: "cancelled", reason: "meeting_cancelled" }),
      ),
      needs: true,
    },
    {
      label: "a Meeting whose Owner's Bot Policy gives none",
      plan: plan(internalTeams(), { botPolicies: new Map([[ana.userId, "none"]]) }),
      meeting: Option.none(),
      needs: false,
    },
    {
      label: "a Calendar Event that is no Meeting",
      plan: plan([]),
      meeting: Option.none(),
      needs: false,
    },
  ] as const;

  for (const { label, plan: planned, meeting, needs } of cases) {
    it(`${needs ? "gives" : "gives no"} new Bot Session to ${label}`, () => {
      assert.strictEqual(needsBotSession(planned, meeting, at("08:00")), needs);
    });
  }

  it("gives no Bot Session to a Meeting that has ended", () => {
    assert.isFalse(needsBotSession(at10, Option.none(), at("10:30")));
  });
});

describe("isFrozen", () => {
  it("freezes a Meeting once its Bot recorded", () => {
    assert.isTrue(
      isFrozen(stored({}, { state: "processing", reason: "left_alone", recordedAt: "10:01" })),
    );
  });

  it("keeps planning a Meeting whose Bot never recorded", () => {
    assert.isFalse(isFrozen(stored({}, { state: "not_admitted", reason: "lobby_timeout" })));
    assert.isFalse(isFrozen(stored()));
  });
});

describe("isApplied", () => {
  const basis = { calendarRevision: 3, organizationVersion: 4 };
  const planned = plan(internalTeams());

  const state = (meeting: Option.Option<StoredCalendarMeeting>) =>
    Option.some({ version: 2, basis, meeting });

  it("finds a plan already applied from the same basis", () => {
    assert.isTrue(isApplied(state(Option.some(stored())), basis, planned));
  });

  it("applies a plan from a newer basis", () => {
    assert.isFalse(
      isApplied(state(Option.some(stored())), { ...basis, calendarRevision: 4 }, planned),
    );
  });

  it("applies a plan that differs from the stored Meeting", () => {
    assert.isFalse(isApplied(state(Option.some(stored({ standing: "skipped" }))), basis, planned));
  });

  it("applies a plan never planned", () => {
    assert.isFalse(isApplied(Option.none(), basis, planned));
  });

  it("finds a Calendar Event that is still no Meeting", () => {
    assert.isTrue(isApplied(state(Option.none()), basis, plan(internalTeams({ isPrivate: true }))));
  });
});

describe("standingOf", () => {
  it("stores a Meeting gone from every calendar as cancelled and any other non-Meeting as no longer a meeting", () => {
    assert.deepStrictEqual(
      [plan([]), plan(internalTeams({ isPrivate: true })), plan(internalTeams())].map(standingOf),
      ["cancelled", "no_longer_a_meeting", "attend"],
    );
  });
});
