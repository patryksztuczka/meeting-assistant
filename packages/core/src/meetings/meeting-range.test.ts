import { assert, describe, it } from "@effect/vitest";
import { DateTime } from "effect";

import { meetingRange } from "./meeting-range.ts";

const now = DateTime.makeUnsafe("2026-12-04T10:00:00.000Z");

const at = (iso: string) => DateTime.makeUnsafe(iso);

const iso = (range: { readonly from: DateTime.Utc; readonly to: DateTime.Utc }) => ({
  from: DateTime.formatIso(range.from),
  to: DateTime.formatIso(range.to),
});

describe("meetingRange", () => {
  it("lists the last 7 days through tomorrow by default", () => {
    assert.deepStrictEqual(iso(meetingRange({}, now)), {
      from: "2026-11-27T10:00:00.000Z",
      to: "2026-12-05T10:00:00.000Z",
    });
  });

  it("keeps a range the caller gave", () => {
    const range = { from: at("2026-10-01T00:00:00.000Z"), to: at("2026-10-31T00:00:00.000Z") };

    assert.deepStrictEqual(iso(meetingRange(range, now)), {
      from: "2026-10-01T00:00:00.000Z",
      to: "2026-10-31T00:00:00.000Z",
    });
  });

  it("caps a range at 92 days from its start", () => {
    const range = { from: at("2026-01-01T00:00:00.000Z"), to: at("2026-12-01T00:00:00.000Z") };

    assert.deepStrictEqual(iso(meetingRange(range, now)), {
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-04-03T00:00:00.000Z",
    });
  });

  it("fills a missing end from the default", () => {
    assert.deepStrictEqual(iso(meetingRange({ from: at("2026-12-01T00:00:00.000Z") }, now)), {
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-05T10:00:00.000Z",
    });
  });
});
