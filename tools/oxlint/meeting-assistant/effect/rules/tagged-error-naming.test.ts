import { tester } from "../../../rule-tester.ts";
import { taggedErrorNamingRule } from "./tagged-error-naming.ts";

const schemaError = (name: string, tag: string): string =>
  `import { Schema } from "effect"; export class ${name} extends Schema.TaggedError<${name}>()("${tag}", { id: Schema.String }) {}`;

const errorsFile = "packages/domain/src/meetings/meeting.errors.ts";

tester.run("@meeting-assistant/effect/tagged-error-naming", taggedErrorNamingRule, {
  valid: [
    { code: schemaError("MeetingNotFoundError", "MeetingNotFoundError"), filename: errorsFile },
    {
      code: 'import { Data } from "effect"; class TitleTooLongError extends Data.TaggedError("TitleTooLongError")<{ n: number }> {}',
      filename: errorsFile,
    },
    {
      code: "class Plain extends Base {}",
      filename: "packages/core/src/meetings/meetings.service.ts",
    },
    {
      code: schemaError("MeetingNotFoundError", "MeetingNotFoundError"),
      filename: "meetings/MeetingErrors.ts",
      options: [{ filePattern: "Errors\\.ts$" }],
    },
    {
      code: schemaError("MeetingNotFoundError", "MeetingNotFoundError"),
      filename: "meetings/anywhere.ts",
      options: [{ filePattern: "" }],
    },
  ],
  invalid: [
    {
      code: schemaError("MeetingNotFound", "MeetingNotFound"),
      filename: errorsFile,
      errors: [{ messageId: "suffix" }],
    },
    {
      code: schemaError("MeetingNotFoundError", "NotFound"),
      filename: errorsFile,
      errors: [{ messageId: "tag" }],
    },
    {
      code: schemaError("MeetingNotFoundError", "MeetingNotFoundError"),
      filename: "packages/core/src/meetings/meetings.service.ts",
      errors: [{ messageId: "location" }],
    },
    {
      code: schemaError("MeetingNotFoundError", "MeetingNotFoundError"),
      filename: "packages/domain/src/meetings/MeetingErrors.ts",
      errors: [{ messageId: "location" }],
    },
    {
      code: 'import { Data as D } from "effect"; class Oops extends D.TaggedError("Boom")<{}> {}',
      filename: errorsFile,
      errors: [{ messageId: "suffix" }, { messageId: "tag" }],
    },
  ],
});
