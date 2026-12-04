import { DateTime, Option, Predicate } from "effect";

import type { CopyChange } from "./calendar-event.store.ts";
import type { CalendarEventData, ICalUId } from "./calendar-event.ts";

export interface StoredCopyVersion {
  readonly iCalUId: ICalUId;
  readonly contentHash: string;
  readonly lastModifiedAt: DateTime.Utc;
  readonly removed: boolean;
}

export type CopyRefresh = "insert" | "update" | "revive" | "tombstone" | "touch" | "keep";

export const isRealChange = (refresh: CopyRefresh) =>
  refresh === "insert" || refresh === "update" || refresh === "revive" || refresh === "tombstone";

export const storableEvent = (event: CalendarEventData): CalendarEventData =>
  event.isPrivate ? { ...event, subject: Option.none() } : event;

const instant = (time: DateTime.Utc) => DateTime.formatIso(time);

const optionalInstant = (time: Option.Option<DateTime.Utc>) =>
  Option.getOrNull(Option.map(time, instant));

export const contentOf = (event: CalendarEventData): string =>
  JSON.stringify([
    event.iCalUId,
    event.kind,
    Option.getOrNull(event.seriesMasterId),
    Option.getOrNull(event.subject),
    instant(event.startsAt),
    instant(event.endsAt),
    event.allDay,
    event.cancelled,
    event.isPrivate,
    Option.getOrNull(Option.map(event.organizer, ({ name, address }) => [name, address])),
    event.isOrganizer,
    event.response,
    optionalInstant(event.respondedAt),
    event.attendees.map((attendee) => [
      attendee.name,
      attendee.address,
      attendee.kind,
      attendee.response,
      optionalInstant(attendee.respondedAt),
    ]),
    Option.getOrNull(event.onlineMeetingUrl),
    Option.getOrNull(event.location),
    event.bodyUrls,
  ]);

const compareModified = (incoming: DateTime.Utc, stored: DateTime.Utc) =>
  DateTime.toEpochMillis(incoming) - DateTime.toEpochMillis(stored);

export const refreshOf = (
  stored: Option.Option<StoredCopyVersion>,
  change: CopyChange,
): CopyRefresh => {
  if (Option.isNone(stored)) {
    return Predicate.isTagged(change, "Upsert") ? "insert" : "keep";
  }

  const current = stored.value;

  if (!Predicate.isTagged(change, "Upsert")) {
    return current.removed ? "keep" : "tombstone";
  }

  const newer = compareModified(change.event.lastModifiedAt, current.lastModifiedAt);

  if (current.removed) {
    return newer >= 0 ? "revive" : "keep";
  }

  if (newer < 0) {
    return "keep";
  }

  if (change.contentHash !== current.contentHash) {
    return "update";
  }

  return newer > 0 ? "touch" : "keep";
};
