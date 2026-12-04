import { DateTime } from "effect";

import type { ReconciliationHorizon, TimeWindow } from "./calendar-event.ts";

const NEAR_LOOKBEHIND = { minutes: 15 };

const NEAR_LOOKAHEAD = { hours: 2 };

const FAR_DAYS = 15;

const SCHEDULE_PERIOD_MINUTES: Record<ReconciliationHorizon, number> = { near: 5, far: 60 };

const MINUTE_MILLIS = 60_000;

export const nearWindow = (now: DateTime.Utc): TimeWindow => ({
  from: DateTime.subtract(now, NEAR_LOOKBEHIND),
  to: DateTime.add(now, NEAR_LOOKAHEAD),
});

export const farWindow = (now: DateTime.Utc): TimeWindow => {
  const from = DateTime.startOf(now, "day");

  return { from, to: DateTime.add(from, { days: FAR_DAYS }) };
};

export const sameInstant = (a: DateTime.Utc, b: DateTime.Utc) =>
  DateTime.toEpochMillis(a) === DateTime.toEpochMillis(b);

export const scheduleRunKey = (horizon: ReconciliationHorizon, now: DateTime.Utc) => {
  const period = SCHEDULE_PERIOD_MINUTES[horizon] * MINUTE_MILLIS;
  const millis = DateTime.toEpochMillis(now);
  const start = DateTime.makeUnsafe(millis - (millis % period));

  return `calendar-${horizon}/${DateTime.formatIso(start)}`;
};
