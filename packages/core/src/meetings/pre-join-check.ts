import type { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import { Context } from "effect";
import type { Effect } from "effect";

import type { CalendarUnavailableError } from "../calendar/index.ts";

export interface PreJoinCheckApi {
  readonly check: (meetingId: MeetingId) => Effect.Effect<void, CalendarUnavailableError>;
}

export class PreJoinCheck extends Context.Service<PreJoinCheck, PreJoinCheckApi>()(
  "meeting-assistant/core/meetings/PreJoinCheck",
) {}
