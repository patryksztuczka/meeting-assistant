import { implement } from "@meeting-assistant/capability";
import { MeetingsService } from "@meeting-assistant/core/meetings";
import { DeletionService } from "@meeting-assistant/core/transcripts";
import { CurrentUser } from "@meeting-assistant/domain/identity/current-user";
import {
  CancelBot,
  DeleteMeeting,
  GetMeeting,
  ListMeetings,
  SendBot,
  ShareMeeting,
  SkipMeeting,
  UnshareMeeting,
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
  implement(SkipMeeting, ({ id }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const meetings = yield* MeetingsService;

      return yield* meetings.skipMeeting(user.id, id);
    }),
  ),
  implement(ShareMeeting, ({ id, memberEmail }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const meetings = yield* MeetingsService;

      return yield* meetings.shareMeeting(user.id, id, memberEmail);
    }),
  ),
  implement(UnshareMeeting, ({ id, memberEmail }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const meetings = yield* MeetingsService;

      return yield* meetings.unshareMeeting(user.id, id, memberEmail);
    }),
  ),
  implement(DeleteMeeting, ({ id }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const deletion = yield* DeletionService;

      return yield* deletion.deleteMeeting(user.id, id);
    }),
  ),
] as const;
