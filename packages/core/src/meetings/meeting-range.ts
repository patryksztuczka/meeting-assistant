import type { MeetingRangeInput } from "@meeting-assistant/domain/meetings/meeting";
import { DateTime, Duration } from "effect";

import type { MeetingRange } from "./meeting.store.ts";

const DEFAULT_LOOK_BACK = Duration.days(7);

const DEFAULT_LOOK_AHEAD = Duration.days(1);

const LONGEST_RANGE = Duration.days(92);

export const meetingRange = (input: MeetingRangeInput, now: DateTime.Utc): MeetingRange => {
  const from = input.from ?? DateTime.subtractDuration(now, DEFAULT_LOOK_BACK);
  const to = input.to ?? DateTime.addDuration(now, DEFAULT_LOOK_AHEAD);

  return { from, to: DateTime.min(to, DateTime.addDuration(from, LONGEST_RANGE)) };
};
