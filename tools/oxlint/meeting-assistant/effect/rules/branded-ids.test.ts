import { tester } from "../../../rule-tester.ts";
import { brandedIdsRule } from "./branded-ids.ts";

const error = { messageId: "unbranded" };

tester.run("@meeting-assistant/effect/branded-ids", brandedIdsRule, {
  valid: [
    'import { Schema } from "effect"; class Meeting extends Schema.Class<Meeting>("Meeting")({ meetingId: MeetingId, confidence: Schema.Number }) {}',
    'import { Schema } from "effect"; const Row = Schema.Struct({ name: Schema.String, listId: ReferenceChannelId });',
    'import { Schema } from "effect"; const MeetingId = Schema.String.pipe(Schema.brand("MeetingId"));',
    "const config = { meetingId: Schema.String };",
    'import { Schema } from "effect"; const Row = Schema.Struct({ valid: Schema.Boolean, paid: Schema.String });',
  ],
  invalid: [
    {
      code: 'import { Schema } from "effect"; class Meeting extends Schema.Class<Meeting>("Meeting")({ meetingId: Schema.String }) {}',
      errors: [error],
    },
    {
      code: 'import { Schema } from "effect"; const Row = Schema.Struct({ id: Schema.UUID, listId: Schema.Number });',
      errors: [error, error],
    },
    {
      code: 'import { Schema } from "effect"; class MeetingNotFoundError extends Schema.TaggedError<MeetingNotFoundError>()("MeetingNotFoundError", { meetingId: Schema.String }) {}',
      errors: [error],
    },
    {
      code: 'import { Schema } from "effect"; const Row = Schema.Struct({ segmentId: Schema.optional(Schema.String) });',
      errors: [error],
    },
    {
      code: 'import { Schema } from "effect"; const Row = Schema.Struct({ ref: Schema.String });',
      options: [{ keyPattern: "^ref$" }],
      errors: [error],
    },
  ],
});
