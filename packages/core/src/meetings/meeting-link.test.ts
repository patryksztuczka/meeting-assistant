import { assert, describe, it } from "@effect/vitest";
import { DateTime } from "effect";

import { adHocReuseSince } from "./meeting-link.ts";

describe("adHocReuseSince", () => {
  it("reuses Ad-hoc Meetings that started in the last 60 minutes", () => {
    const now = DateTime.makeUnsafe("2026-12-04T10:30:00.000Z");

    assert.strictEqual(DateTime.formatIso(adHocReuseSince(now)), "2026-12-04T09:30:00.000Z");
  });
});
