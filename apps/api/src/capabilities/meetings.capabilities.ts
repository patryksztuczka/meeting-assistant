import { implement } from "@meeting-assistant/capability";
import { MeetingsService } from "@meeting-assistant/core/meetings";
import { CurrentUser } from "@meeting-assistant/domain/identity/current-user";
import {
  CancelBot,
  GetMeeting,
  ListMeetings,
  SendBot,
} from "@meeting-assistant/domain/meetings/meetings.contracts";
import { Effect } from "effect";

export const MeetingsCapabilities = [
  implement(SendBot, ({ meetingLink }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const meetings = yield* MeetingsService;

      return yield* meetings.sendBot(user, meetingLink);
    }),
  ),
  implement(CancelBot, ({ id }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const meetings = yield* MeetingsService;

      return yield* meetings.cancelBot(user.id, id);
    }),
  ),
  implement(GetMeeting, ({ id }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const meetings = yield* MeetingsService;

      return yield* meetings.getMeeting(user.id, id);
    }),
  ),
  implement(ListMeetings, (range) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const meetings = yield* MeetingsService;

      return { meetings: yield* meetings.listMeetings(user.id, range) };
    }),
  ),
] as const;
