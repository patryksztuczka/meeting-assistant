import { DeltaCursor, FetchedEvent, GraphEventId, ICalUId } from "@meeting-assistant/core/calendar";
import type {
  CalendarEventData,
  DeltaPage,
  EventAttendee,
  EventKind,
  EventResponse,
  TimeWindow,
} from "@meeting-assistant/core/calendar";
import type { EntraObjectId } from "@meeting-assistant/core/organization";
import { DateTime, Option, Order, Result } from "effect";

export type FakeMeetingLinkKind = "teams" | "teams_short" | "meet";

export type FakeResponse = "accepted" | "tentative" | "declined";

export interface FakeContact {
  readonly name: string;
  readonly email: string;
}

export interface FakeAttendee {
  readonly person: FakeContact;
  readonly response?: FakeResponse;
  readonly respondedAt?: DateTime.Utc;
  readonly type?: "required" | "optional";
}

export interface FakeEventRequest {
  readonly organizer: FakeContact;
  readonly attendees?: ReadonlyArray<FakeAttendee>;
  readonly subject?: string;
  readonly startsAt: DateTime.Utc;
  readonly endsAt: DateTime.Utc;
  readonly allDay?: boolean;
  readonly meetingLink?: FakeMeetingLinkKind;
  readonly location?: string;
  readonly body?: string;
  readonly isPrivate?: boolean;
  readonly dailyOccurrences?: number;
}

export interface FakeEventChange {
  readonly subject?: string;
  readonly meetingLink?: FakeMeetingLinkKind;
  readonly location?: string;
  readonly body?: string;
  readonly isPrivate?: boolean;
  readonly attendees?: ReadonlyArray<FakeAttendee>;
}

export interface FakeEventTimes {
  readonly startsAt: DateTime.Utc;
  readonly endsAt?: DateTime.Utc;
}

export interface FakeEvent {
  readonly iCalUId: ICalUId;
  readonly occurrences: ReadonlyArray<ICalUId>;
  readonly link: Option.Option<string>;
}

export type AttendeeCopies = "cancelled" | "removed";

export type ChangeType = "created" | "updated" | "deleted";

export interface CopyNotice {
  readonly mailbox: EntraObjectId;
  readonly id: GraphEventId;
  readonly changeType: ChangeType;
  readonly version: number;
}

export type MailboxOf = (address: string) => Option.Option<EntraObjectId>;

interface AttendeeEntry {
  readonly name: string;
  readonly address: string;
  readonly type: "required" | "optional";
  response: "none" | FakeResponse;
  respondedAt: Option.Option<DateTime.Utc>;
}

interface Item {
  readonly iCalUId: ICalUId;
  kind: EventKind | "series";
  readonly series: Option.Option<ICalUId>;
  readonly organizer: FakeContact;
  subject: Option.Option<string>;
  startsAt: DateTime.Utc;
  endsAt: DateTime.Utc;
  readonly allDay: boolean;
  isPrivate: boolean;
  attendees: Array<AttendeeEntry>;
  meetingLink: Option.Option<{ readonly kind: FakeMeetingLinkKind; readonly link: string }>;
  location: Option.Option<string>;
  notes: string;
  cancelled: boolean;
}

interface Copy {
  readonly id: GraphEventId;
  readonly mailbox: EntraObjectId;
  readonly item: Item;
  readonly isOrganizer: boolean;
  readonly orphan: boolean;
  deleted: boolean;
  response: EventResponse;
  respondedAt: Option.Option<DateTime.Utc>;
  lastModifiedAt: DateTime.Utc;
  version: number;
}

interface Cursor {
  readonly mailbox: EntraObjectId;
  readonly window: TimeWindow;
  readonly seen: ReadonlyMap<GraphEventId, number>;
  expired: boolean;
}

type Scope = "series" | "item";

const MAX_BODY_URLS = 50;

const urlsIn = (body: string): ReadonlyArray<string> =>
  [...body.matchAll(/https:\/\/[^\s<>"]+/g)].map(([url]) => url).slice(0, MAX_BODY_URLS);

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const overlaps = (item: Item, window: TimeWindow) =>
  DateTime.isLessThan(item.startsAt, window.to) && DateTime.isGreaterThan(item.endsAt, window.from);

const byStart = Order.combine(
  Order.mapInput(DateTime.Order, (copy: Copy) => copy.item.startsAt),
  Order.mapInput(Order.String, (copy: Copy) => copy.id),
);

const shifted = (time: DateTime.Utc, millis: number) =>
  DateTime.makeUnsafe(DateTime.toEpochMillis(time) + millis);

const millisBetween = (from: DateTime.Utc, to: DateTime.Utc) =>
  DateTime.toEpochMillis(to) - DateTime.toEpochMillis(from);

const letters = (counter: number, length: number) =>
  Array.from({ length }, (_, position) =>
    String.fromCharCode(97 + (Math.floor(counter / 26 ** (length - 1 - position)) % 26)),
  ).join("");

export const fakeCalendars = (tenantId: string, mailboxOf: MailboxOf) => {
  const items = new Map<ICalUId, Item>();
  const copies = new Map<GraphEventId, Copy>();
  const cursors = new Map<DeltaCursor, Cursor>();
  let counter = 0;

  const next = () => {
    counter += 1;

    return counter;
  };

  const newICalUId = () =>
    ICalUId.make(
      `040000008200E00074C5B7101A82E00800000000${next().toString(16).toUpperCase().padStart(24, "0")}`,
    );

  const newGraphEventId = () => GraphEventId.make(`AAMkAGZha2UtZXZlbnQ-${next()}`);

  const linkOf = (kind: FakeMeetingLinkKind): string => {
    const n = next();

    if (kind === "meet") {
      const code = letters(n, 10);

      return `https://meet.google.com/${code.slice(0, 3)}-${code.slice(3, 7)}-${code.slice(7)}`;
    }

    if (kind === "teams_short") {
      return `https://teams.microsoft.com/meet/${400_000_000_000 + n}?p=fake${n}`;
    }

    return `https://teams.microsoft.com/l/meetup-join/19%3ameeting_ZmFrZS1tZWV0aW5n${n}%40thread.v2/0?context=%7b%22Tid%22%3a%22${tenantId}%22%7d`;
  };

  const itemOrDie = (iCalUId: ICalUId): Item => {
    const item = items.get(iCalUId);

    if (item === undefined) throw new Error(`FakeMicrosoft365 has no event ${iCalUId}`);

    return item;
  };

  const occurrencesOf = (series: Item): ReadonlyArray<Item> =>
    [...items.values()].filter((item) => Option.contains(item.series, series.iCalUId));

  const copiesOf = (item: Item): ReadonlyArray<Copy> =>
    [...copies.values()].filter((copy) => copy.item === item && !copy.deleted);

  const masterCopyOf = (series: ICalUId, mailbox: EntraObjectId) =>
    Option.fromNullishOr(
      [...copies.values()].find(
        (copy) => copy.item.iCalUId === series && copy.mailbox === mailbox && !copy.deleted,
      ),
    );

  const meetingLinkOf = (kind: FakeMeetingLinkKind) => ({ kind, link: linkOf(kind) });

  const linkViewOf = (item: Item) =>
    Option.match(item.meetingLink, {
      onNone: () => ({
        onlineMeetingUrl: Option.none<string>(),
        location: item.location,
        body: item.notes,
      }),
      onSome: ({ kind, link }) => {
        const isMeet = kind === "meet";

        return {
          onlineMeetingUrl: isMeet ? Option.none<string>() : Option.some(link),
          location: Option.orElse(item.location, () =>
            Option.some(isMeet ? link : "Microsoft Teams Meeting"),
          ),
          body: `${item.notes}\n${isMeet ? "Join with Google Meet" : "Join the meeting now"}: ${link}\n`,
        };
      },
    });

  const attendeeEntryOf = (attendee: FakeAttendee, now: DateTime.Utc): AttendeeEntry => ({
    name: attendee.person.name,
    address: attendee.person.email,
    type: attendee.type ?? "required",
    response: attendee.response ?? "none",
    respondedAt: Option.isSome(Option.fromNullishOr(attendee.response))
      ? Option.some(attendee.respondedAt ?? now)
      : Option.none(),
  });

  const recipientsOf = (item: Item): ReadonlyArray<EntraObjectId> => [
    ...new Set(
      [item.organizer.email, ...item.attendees.map((attendee) => attendee.address)].flatMap(
        (address) => Option.toArray(mailboxOf(address)),
      ),
    ),
  ];

  const ownEntry = (item: Item, mailbox: EntraObjectId) =>
    Option.fromNullishOr(
      item.attendees.find((attendee) => Option.contains(mailboxOf(attendee.address), mailbox)),
    );

  const addCopy = (item: Item, mailbox: EntraObjectId, orphan: boolean, now: DateTime.Utc) => {
    const isOrganizer = Option.contains(mailboxOf(item.organizer.email), mailbox);
    const entry = ownEntry(item, mailbox);

    const copy: Copy = {
      id: newGraphEventId(),
      mailbox,
      item,
      isOrganizer,
      orphan,
      deleted: false,
      response: isOrganizer
        ? "organizer"
        : Option.match(entry, {
            onNone: () => "not_responded",
            onSome: ({ response }) => (response === "none" ? "not_responded" : response),
          }),
      respondedAt: isOrganizer ? Option.none() : Option.flatMap(entry, (e) => e.respondedAt),
      lastModifiedAt: now,
      version: 1,
    };

    copies.set(copy.id, copy);

    return copy;
  };

  const touch = (copy: Copy, now: DateTime.Utc) => {
    copy.lastModifiedAt = now;
    copy.version += 1;
  };

  const noticeOf = (copy: Copy, changeType: ChangeType): CopyNotice => ({
    mailbox: copy.mailbox,
    id: copy.id,
    changeType,
    version: copy.version,
  });

  const kindOf = (copy: Copy): EventKind => {
    if (copy.orphan) return "single";

    const kind = copy.item.kind;

    return kind === "series" ? "single" : kind;
  };

  const viewOf = (copy: Copy): CalendarEventData => {
    const item = copy.item;
    const links = linkViewOf(item);

    const attendees = item.attendees.map((attendee): EventAttendee => ({
      name: attendee.name,
      address: attendee.address,
      kind: attendee.type,
      response: copy.isOrganizer ? attendee.response : "none",
      respondedAt: copy.isOrganizer ? attendee.respondedAt : Option.none(),
    }));

    return {
      graphEventId: copy.id,
      iCalUId: item.iCalUId,
      kind: kindOf(copy),
      seriesMasterId: copy.orphan
        ? Option.none()
        : Option.flatMap(item.series, (series) =>
            Option.map(masterCopyOf(series, copy.mailbox), (master) => master.id),
          ),
      subject: item.subject,
      startsAt: item.startsAt,
      endsAt: item.endsAt,
      allDay: item.allDay,
      cancelled: item.cancelled,
      isPrivate: item.isPrivate,
      organizer: Option.some({ name: item.organizer.name, address: item.organizer.email }),
      isOrganizer: copy.isOrganizer,
      response: copy.response,
      respondedAt: copy.respondedAt,
      attendees,
      onlineMeetingUrl: links.onlineMeetingUrl,
      location: links.location,
      bodyUrls: urlsIn(links.body),
      lastModifiedAt: copy.lastModifiedAt,
    };
  };

  const scopeOf = (item: Item): Scope => (item.kind === "series" ? "series" : "item");

  const affectedBy = (item: Item, exceptionsToo: boolean): ReadonlyArray<Item> =>
    item.kind === "series"
      ? [
          item,
          ...occurrencesOf(item).filter(
            (occurrence) => exceptionsToo || occurrence.kind === "occurrence",
          ),
        ]
      : [item];

  const noticesFor = (
    scope: Scope,
    changes: ReadonlyArray<{ readonly copy: Copy; readonly changeType: ChangeType }>,
  ): ReadonlyArray<CopyNotice> =>
    changes.flatMap(({ copy, changeType }) =>
      scope === "item" || copy.item.kind === "series" ? [noticeOf(copy, changeType)] : [],
    );

  const touchAll = (affected: ReadonlyArray<Item>, now: DateTime.Utc) =>
    affected.flatMap((item) =>
      copiesOf(item).map((copy) => {
        touch(copy, now);

        return { copy, changeType: "updated" as const };
      }),
    );

  const markException = (item: Item) => {
    if (item.kind === "occurrence") item.kind = "exception";
  };

  const fakeEventOf = (item: Item): FakeEvent => ({
    iCalUId: item.iCalUId,
    occurrences:
      item.kind === "series" ? occurrencesOf(item).map((occurrence) => occurrence.iCalUId) : [],
    link: Option.map(item.meetingLink, ({ link }) => link),
  });

  const create = (request: FakeEventRequest, now: DateTime.Utc) => {
    const occurrences = request.dailyOccurrences ?? 0;
    const meetingLink = Option.map(Option.fromNullishOr(request.meetingLink), meetingLinkOf);

    const itemAt = (
      kind: Item["kind"],
      series: Option.Option<ICalUId>,
      startsAt: DateTime.Utc,
      endsAt: DateTime.Utc,
    ): Item => ({
      iCalUId: newICalUId(),
      kind,
      series,
      organizer: request.organizer,
      subject: Option.fromNullishOr(request.subject),
      startsAt,
      endsAt,
      allDay: request.allDay ?? false,
      isPrivate: request.isPrivate ?? false,
      attendees: (request.attendees ?? []).map((attendee) => attendeeEntryOf(attendee, now)),
      meetingLink,
      location: Option.fromNullishOr(request.location),
      notes: request.body ?? "",
      cancelled: false,
    });

    if (!DateTime.isLessThan(request.startsAt, request.endsAt)) {
      throw new Error("FakeMicrosoft365.createEvent needs startsAt before endsAt");
    }

    const root = itemAt(
      occurrences > 0 ? "series" : "single",
      Option.none(),
      request.startsAt,
      request.endsAt,
    );

    const created = [
      root,
      ...Array.from({ length: occurrences }, (_, day) =>
        itemAt(
          "occurrence",
          Option.some(root.iCalUId),
          DateTime.add(request.startsAt, { days: day }),
          DateTime.add(request.endsAt, { days: day }),
        ),
      ),
    ];

    for (const item of created) items.set(item.iCalUId, item);

    const changes = created.flatMap((item) =>
      recipientsOf(item).map((mailbox) => ({
        copy: addCopy(item, mailbox, false, now),
        changeType: "created" as const,
      })),
    );

    return { event: fakeEventOf(root), notices: noticesFor(scopeOf(root), changes) };
  };

  const move = (iCalUId: ICalUId, times: FakeEventTimes, now: DateTime.Utc) => {
    const target = itemOrDie(iCalUId);
    const shift = millisBetween(target.startsAt, times.startsAt);

    const duration = Option.match(Option.fromNullishOr(times.endsAt), {
      onNone: () => millisBetween(target.startsAt, target.endsAt),
      onSome: (endsAt) => millisBetween(times.startsAt, endsAt),
    });

    const affected = affectedBy(target, false);

    for (const item of affected) {
      item.startsAt = shifted(item.startsAt, shift);
      item.endsAt = shifted(item.startsAt, duration);
    }

    markException(target);

    return noticesFor(scopeOf(target), touchAll(affected, now));
  };

  const syncRecipients = (item: Item, before: ReadonlyArray<EntraObjectId>, now: DateTime.Utc) => {
    const after = recipientsOf(item);

    const removed = copiesOf(item)
      .filter((copy) => !after.includes(copy.mailbox))
      .map((copy) => {
        copy.deleted = true;
        touch(copy, now);

        return { copy, changeType: "deleted" as const };
      });

    const added = after
      .filter((mailbox) => !before.includes(mailbox))
      .map((mailbox) => ({
        copy: addCopy(item, mailbox, false, now),
        changeType: "created" as const,
      }));

    const updated = copiesOf(item)
      .filter((copy) => before.includes(copy.mailbox))
      .map((copy) => {
        touch(copy, now);

        return { copy, changeType: "updated" as const };
      });

    return [...removed, ...added, ...updated];
  };

  const update = (iCalUId: ICalUId, change: FakeEventChange, now: DateTime.Utc) => {
    const target = itemOrDie(iCalUId);
    const meetingLink = Option.map(Option.fromNullishOr(change.meetingLink), meetingLinkOf);

    const changes = affectedBy(target, false).flatMap((item) => {
      const before = copiesOf(item).map((copy) => copy.mailbox);

      item.subject = Option.orElse(Option.fromNullishOr(change.subject), () => item.subject);
      item.isPrivate = change.isPrivate ?? item.isPrivate;
      item.notes = change.body ?? item.notes;
      item.location = Option.orElse(Option.fromNullishOr(change.location), () => item.location);
      item.meetingLink = Option.orElse(meetingLink, () => item.meetingLink);

      if (change.attendees !== undefined) {
        item.attendees = change.attendees.map((attendee) => attendeeEntryOf(attendee, now));
      }

      return syncRecipients(item, before, now);
    });

    markException(target);

    return { event: fakeEventOf(target), notices: noticesFor(scopeOf(target), changes) };
  };

  const cancel = (iCalUId: ICalUId, attendeeCopies: AttendeeCopies, now: DateTime.Utc) => {
    const target = itemOrDie(iCalUId);

    const changes = affectedBy(target, true).flatMap((item) => {
      item.cancelled = true;

      return copiesOf(item).map((copy) => {
        const removed = copy.isOrganizer || attendeeCopies === "removed";

        copy.deleted = removed;
        touch(copy, now);

        return { copy, changeType: removed ? ("deleted" as const) : ("updated" as const) };
      });
    });

    return noticesFor(scopeOf(target), changes);
  };

  const respond = (
    iCalUId: ICalUId,
    person: FakeContact,
    response: FakeResponse,
    at: DateTime.Utc,
    now: DateTime.Utc,
  ) => {
    const target = itemOrDie(iCalUId);

    const changes = affectedBy(target, true).flatMap((item) => {
      const entry = item.attendees.find((attendee) => sameAddress(attendee.address, person.email));

      if (entry === undefined) return [];

      entry.response = response;
      entry.respondedAt = Option.some(at);

      return copiesOf(item)
        .filter(
          (copy) => copy.isOrganizer || Option.contains(mailboxOf(person.email), copy.mailbox),
        )
        .map((copy) => {
          if (!copy.isOrganizer) {
            copy.response = response;
            copy.respondedAt = Option.some(at);
          }

          touch(copy, now);

          return { copy, changeType: "updated" as const };
        });
    });

    return noticesFor(scopeOf(target), changes);
  };

  const inviteToOccurrence = (iCalUId: ICalUId, attendee: FakeAttendee, now: DateTime.Utc) => {
    const item = itemOrDie(iCalUId);

    if (Option.isNone(item.series)) {
      throw new Error(`FakeMicrosoft365 event ${iCalUId} is not an Occurrence`);
    }

    item.attendees = [...item.attendees, attendeeEntryOf(attendee, now)];
    markException(item);

    const updated = touchAll([item], now);

    const invited = Option.toArray(mailboxOf(attendee.person.email)).map((mailbox) => ({
      copy: addCopy(item, mailbox, true, now),
      changeType: "created" as const,
    }));

    return noticesFor("item", [...updated, ...invited]);
  };

  const removeFromCalendar = (iCalUId: ICalUId, person: FakeContact, now: DateTime.Utc) => {
    const target = itemOrDie(iCalUId);

    const changes = affectedBy(target, true).flatMap((item) =>
      copiesOf(item)
        .filter((copy) => Option.contains(mailboxOf(person.email), copy.mailbox))
        .map((copy) => {
          copy.deleted = true;
          touch(copy, now);

          return { copy, changeType: "deleted" as const };
        }),
    );

    return noticesFor(scopeOf(target), changes);
  };

  const copyIdOf = (iCalUId: ICalUId, person: FakeContact) =>
    Option.flatMap(mailboxOf(person.email), (mailbox) =>
      Option.map(
        Option.fromNullishOr(copiesOf(itemOrDie(iCalUId)).find((copy) => copy.mailbox === mailbox)),
        (copy) => copy.id,
      ),
    );

  const liveCopy = (mailbox: EntraObjectId, id: GraphEventId) =>
    Option.filter(
      Option.fromNullishOr(copies.get(id)),
      (copy) => copy.mailbox === mailbox && !copy.deleted,
    );

  const inWindow = (mailbox: EntraObjectId, window: TimeWindow): ReadonlyArray<Copy> =>
    [...copies.values()]
      .filter(
        (copy) =>
          copy.mailbox === mailbox &&
          !copy.deleted &&
          copy.item.kind !== "series" &&
          overlaps(copy.item, window),
      )
      .toSorted(byStart);

  const getEvent = (mailbox: EntraObjectId, id: GraphEventId): FetchedEvent =>
    Option.match(liveCopy(mailbox, id), {
      onNone: () => FetchedEvent.cases.NotFound.make({}),
      onSome: (copy) =>
        copy.item.kind === "series"
          ? FetchedEvent.cases.SeriesMaster.make({ id: copy.id })
          : FetchedEvent.cases.Found.make({ event: viewOf(copy) }),
    });

  const listWindow = (mailbox: EntraObjectId, window: TimeWindow) =>
    inWindow(mailbox, window).map(viewOf);

  const listOccurrences = (mailbox: EntraObjectId, masterId: GraphEventId, window: TimeWindow) =>
    Option.match(
      Option.filter(liveCopy(mailbox, masterId), (copy) => copy.item.kind === "series"),
      {
        onNone: () => [],
        onSome: (master) =>
          inWindow(mailbox, window)
            .filter(
              (copy) => !copy.orphan && Option.contains(copy.item.series, master.item.iCalUId),
            )
            .map(viewOf),
      },
    );

  const readChanges = (
    mailbox: EntraObjectId,
    window: TimeWindow,
    cursor: Option.Option<DeltaCursor>,
  ): Result.Result<DeltaPage, "expired"> => {
    const previous = Option.map(cursor, (token) => Option.fromNullishOr(cursors.get(token)));

    if (
      Option.isSome(previous) &&
      Option.match(previous.value, {
        onNone: () => true,
        onSome: (found) => found.expired || found.mailbox !== mailbox,
      })
    ) {
      return Result.fail("expired");
    }

    const seenBefore = Option.flatten(previous);

    const deltaWindow = Option.match(seenBefore, {
      onNone: () => window,
      onSome: (found) => found.window,
    });

    const current = inWindow(mailbox, deltaWindow);
    const seen = new Map(current.map((copy) => [copy.id, copy.version] as const));
    const token = DeltaCursor.make(`fake-delta-${next()}`);

    cursors.set(token, { mailbox, window: deltaWindow, seen, expired: false });

    return Option.match(seenBefore, {
      onNone: () =>
        Result.succeed({
          changed: current.map(viewOf),
          removed: [],
          cursor: token,
          fullListing: true,
        }),
      onSome: (found) =>
        Result.succeed({
          changed: current.filter((copy) => found.seen.get(copy.id) !== copy.version).map(viewOf),
          removed: [...found.seen.keys()].filter((id) => !seen.has(id)),
          cursor: token,
          fullListing: false,
        }),
    });
  };

  const expireCursors = (mailbox: EntraObjectId) => {
    for (const found of cursors.values()) {
      if (found.mailbox === mailbox) found.expired = true;
    }
  };

  return {
    create,
    move,
    update,
    cancel,
    respond,
    inviteToOccurrence,
    removeFromCalendar,
    copyIdOf,
    getEvent,
    listWindow,
    listOccurrences,
    readChanges,
    expireCursors,
  };
};
