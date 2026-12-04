import { assert, describe, it } from "@effect/vitest";
import { DateTime } from "effect";

import type { TimeWindow } from "./calendar-event.ts";
import { farWindow, nearWindow, scheduleRunKey } from "./calendar-windows.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);

const isoOf = (window: TimeWindow) => [
  DateTime.formatIso(window.from),
  DateTime.formatIso(window.to),
];

describe("nearWindow", () => {
  it("reads from 15 minutes ago to 2 hours ahead", () => {
    assert.deepStrictEqual(isoOf(nearWindow(at("2026-12-04T09:40:00.000Z"))), [
      "2026-12-04T09:25:00.000Z",
      "2026-12-04T11:40:00.000Z",
    ]);
  });
});

describe("farWindow", () => {
  it("starts at midnight UTC and covers 15 days", () => {
    assert.deepStrictEqual(isoOf(farWindow(at("2026-12-04T23:59:59.000Z"))), [
      "2026-12-04T00:00:00.000Z",
      "2026-12-19T00:00:00.000Z",
    ]);
  });

  it("starts a new window when the day rolls over", () => {
    assert.deepStrictEqual(isoOf(farWindow(at("2026-12-05T00:00:00.000Z"))), [
      "2026-12-05T00:00:00.000Z",
      "2026-12-20T00:00:00.000Z",
    ]);
  });
});

describe("scheduleRunKey", () => {
  it("names one near run per five minutes", () => {
    assert.strictEqual(
      scheduleRunKey("near", at("2026-12-04T09:44:59.000Z")),
      "calendar-near/2026-12-04T09:40:00.000Z",
    );
    assert.strictEqual(
      scheduleRunKey("near", at("2026-12-04T09:45:00.000Z")),
      "calendar-near/2026-12-04T09:45:00.000Z",
    );
  });

  it("names one far run per hour", () => {
    assert.strictEqual(
      scheduleRunKey("far", at("2026-12-04T09:07:00.000Z")),
      "calendar-far/2026-12-04T09:00:00.000Z",
    );
  });
});
