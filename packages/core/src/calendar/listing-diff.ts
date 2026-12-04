import type { GraphEventId } from "./calendar-event.ts";

interface HasGraphEventId {
  readonly graphEventId: GraphEventId;
}

export const missedIds = (
  stored: ReadonlyArray<HasGraphEventId>,
  listed: ReadonlyArray<HasGraphEventId>,
): ReadonlyArray<GraphEventId> => {
  const seen = new Set(listed.map((event) => event.graphEventId));

  return [...new Set(stored.map((copy) => copy.graphEventId))].filter((id) => !seen.has(id));
};
