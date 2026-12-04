import { implement } from "@meeting-assistant/capability";
import { MeetingsService } from "@meeting-assistant/core/meetings";
import { CurrentUser } from "@meeting-assistant/domain/identity/current-user";
import { ListMembers, SetMyBotPolicy } from "@meeting-assistant/domain/meetings/members.contracts";
import { Effect } from "effect";

export const MembersCapabilities = [
  implement(ListMembers, () =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const meetings = yield* MeetingsService;

      return { members: yield* meetings.listMembers(user) };
    }),
  ),
  implement(SetMyBotPolicy, ({ botPolicy }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const meetings = yield* MeetingsService;

      return yield* meetings.setMyBotPolicy(user, botPolicy);
    }),
  ),
] as const;
