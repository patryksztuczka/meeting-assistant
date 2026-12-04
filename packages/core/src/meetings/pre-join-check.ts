import { Context } from "effect";
import type { Effect } from "effect";

import type { CalendarUnavailableError, ICalUId } from "../calendar/index.ts";
import type { MeetingPlanConflictError } from "./meetings.errors.ts";

export interface PreJoinCheckApi {
  readonly check: (
    iCalUId: ICalUId,
  ) => Effect.Effect<void, CalendarUnavailableError | MeetingPlanConflictError>;
}

export class PreJoinCheck extends Context.Service<PreJoinCheck, PreJoinCheckApi>()(
  "meeting-assistant/core/meetings/PreJoinCheck",
) {}
