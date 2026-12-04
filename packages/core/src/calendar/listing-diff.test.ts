import { assert, describe, it } from "@effect/vitest";

import { GraphEventId } from "./calendar-event.ts";
import { missedIds } from "./listing-diff.ts";

describe("missedIds", () => {
  it("names stored copies a listing did not return, once each", () => {
    const id = (value: string) => ({ graphEventId: GraphEventId.make(value) });

    assert.deepStrictEqual(missedIds([id("a"), id("b"), id("b"), id("c")], [id("a")]), [
      GraphEventId.make("b"),
      GraphEventId.make("c"),
    ]);
  });
});
