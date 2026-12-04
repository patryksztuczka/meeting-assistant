import { assert, describe, it } from "@effect/vitest";
import { DateTime, Option } from "effect";

import { CopyChange } from "./calendar-event.store.ts";
import { GraphEventId, ICalUId } from "./calendar-event.ts";
import type { CalendarEventData } from "./calendar-event.ts";
import { contentOf, isRealChange, refreshOf, storableEvent } from "./copy-refresh.ts";
import type { StoredCopyVersion } from "./copy-refresh.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);

const event = (overrides: Partial<CalendarEventData> = {}): CalendarEventData => ({
  graphEventId: GraphEventId.make("event-1"),
  iCalUId: ICalUId.make("ical-1"),
  kind: "single",
  seriesMasterId: Option.none(),
  subject: Option.some("Planning"),
  startsAt: at("2026-12-04T10:00:00.000Z"),
  endsAt: at("2026-12-04T11:00:00.000Z"),
  allDay: false,
  cancelled: false,
  isPrivate: false,
  organizer: Option.some({ name: "Ana", address: "ana@contoso.com" }),
  isOrganizer: true,
  response: "organizer",
  respondedAt: Option.none(),
  attendees: [],
  onlineMeetingUrl: Option.none(),
  location: Option.none(),
  bodyUrls: [],
  lastModifiedAt: at("2026-12-04T08:00:00.000Z"),
  ...overrides,
});

const upsert = (data: CalendarEventData, contentHash = "hash-a") =>
  CopyChange.cases.Upsert.make({ event: data, contentHash });

const remove = CopyChange.cases.Remove.make({ graphEventId: GraphEventId.make("event-1") });

const stored = (overrides: Partial<StoredCopyVersion> = {}) =>
  Option.some<StoredCopyVersion>({
    iCalUId: ICalUId.make("ical-1"),
    contentHash: "hash-a",
    lastModifiedAt: at("2026-12-04T08:00:00.000Z"),
    removed: false,
    ...overrides,
  });

const later = { lastModifiedAt: at("2026-12-04T08:05:00.000Z") };

const earlier = { lastModifiedAt: at("2026-12-04T07:55:00.000Z") };

describe("refreshOf", () => {
  it.each([
    ["a copy never seen", Option.none(), upsert(event()), "insert"],
    ["the same content again", stored(), upsert(event()), "keep"],
    ["the same content modified later", stored(), upsert(event(later)), "touch"],
    ["new content modified later", stored(), upsert(event(later), "hash-b"), "update"],
    ["new content modified at the same time", stored(), upsert(event(), "hash-b"), "update"],
    ["an older fetch arriving late", stored(), upsert(event(earlier), "hash-b"), "keep"],
    ["a 404 for a live copy", stored(), remove, "tombstone"],
    ["a 404 for a copy never seen", Option.none(), remove, "keep"],
    ["a 404 for a removed copy", stored({ removed: true }), remove, "keep"],
    ["a removed copy found again", stored({ removed: true }), upsert(event()), "revive"],
    ["a stale fetch of a removed copy", stored({ removed: true }), upsert(event(earlier)), "keep"],
  ] as const)("%s", (_, current, change, expected) => {
    assert.strictEqual(refreshOf(current, change), expected);
  });

  it("counts only writes of content as real changes", () => {
    assert.deepStrictEqual(
      (["insert", "update", "revive", "tombstone", "touch", "keep"] as const).filter(isRealChange),
      ["insert", "update", "revive", "tombstone"],
    );
  });
});

describe("contentOf", () => {
  it("ignores when Graph last touched the copy", () => {
    assert.strictEqual(contentOf(event()), contentOf(event(later)));
  });

  it("sees a move, a new link and a response", () => {
    const base = contentOf(event());

    assert.notStrictEqual(contentOf(event({ startsAt: at("2026-12-04T10:30:00.000Z") })), base);
    assert.notStrictEqual(contentOf(event({ onlineMeetingUrl: Option.some("https://x") })), base);
    assert.notStrictEqual(contentOf(event({ response: "accepted" })), base);
  });
});

describe("storableEvent", () => {
  it("keeps no subject of a Private event", () => {
    assert.isTrue(Option.isNone(storableEvent(event({ isPrivate: true })).subject));
  });

  it("keeps the subject of any other event", () => {
    assert.deepStrictEqual(storableEvent(event()).subject, Option.some("Planning"));
  });
});
