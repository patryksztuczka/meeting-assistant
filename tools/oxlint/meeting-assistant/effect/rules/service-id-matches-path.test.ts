import { tester } from "../../../rule-tester.ts";
import { serviceIdMatchesPathRule } from "./service-id-matches-path.ts";

const service = (name: string, id: string): string =>
  `import { Context } from "effect"; export class ${name} extends Context.Service<${name}, Api>()(${JSON.stringify(id)}) {}`;

const moduleFile = "packages/core/src/meetings/meetings.service.ts";

const fileLayout = { prefix: "meeting-assistant", sourceRoot: "packages/*/src", idSource: "file" };

tester.run("@meeting-assistant/effect/service-id-matches-path", serviceIdMatchesPathRule, {
  valid: [
    {
      code: service("MeetingsService", "meeting-assistant/core/meetings/MeetingsService"),
      filename: moduleFile,
    },
    {
      code: service("MeetingStore", "meeting-assistant/core/meetings/MeetingStore"),
      filename: "packages/core/src/meetings/meeting.store.ts",
    },
    {
      code: service("MeetingRepository", "meeting-assistant/database/MeetingRepository"),
      filename: "packages/database/src/meeting.repository.ts",
    },
    {
      code: service("Auth", "meeting-assistant/auth/Auth"),
      filename: "packages/auth/src/better-auth.ts",
    },
    {
      code: service("CurrentUser", "meeting-assistant/domain/auth/CurrentUser"),
      filename: "packages/domain/src/auth/current-user.ts",
    },
    {
      code: service("S3Storage", "meeting-assistant/storage/S3Storage"),
      filename: "packages/storage/src/s3-storage.ts",
    },
    { code: service("Anything", "whatever"), filename: "scripts/tool.ts" },
    {
      code: service("TestPostgres", "meeting-assistant/testing/TestPostgres"),
      filename: "packages/database/src/testing/pg-test.ts",
      options: [{ extraRoots: { "packages/database/src/testing": "meeting-assistant/testing" } }],
    },
    {
      code: service("MeetingMatcher", "meeting-assistant/meetings/matching/MeetingMatcher"),
      filename: "packages/app/src/meetings/matching/MeetingMatcher.ts",
      options: [fileLayout],
    },
  ],
  invalid: [
    {
      code: service("MeetingsService", "MeetingsService"),
      filename: moduleFile,
      errors: [{ messageId: "id" }],
      output: service("MeetingsService", "meeting-assistant/core/meetings/MeetingsService"),
    },
    {
      code: service("MeetingRepository", "meeting-assistant/core/database/MeetingRepository"),
      filename: "packages/database/src/meeting.repository.ts",
      errors: [{ messageId: "id" }],
      output: service("MeetingRepository", "meeting-assistant/database/MeetingRepository"),
    },
    {
      code: service("S3Storage", "meeting-assistant/s3/S3Storage"),
      filename: "packages/storage/src/s3-storage.ts",
      errors: [{ messageId: "id" }],
      output: service("S3Storage", "meeting-assistant/storage/S3Storage"),
    },
    {
      code: service("CurrentUser", "meeting-assistant/auth/CurrentUser"),
      filename: "packages/domain/src/auth/current-user.ts",
      errors: [{ messageId: "id" }],
      output: service("CurrentUser", "meeting-assistant/domain/auth/CurrentUser"),
    },
    {
      code: service("Matcher", "meeting-assistant/meetings/matching/MeetingMatcher"),
      filename: "packages/app/src/meetings/matching/MeetingMatcher.ts",
      options: [fileLayout],
      errors: [{ messageId: "className" }],
    },
    {
      code: service("MeetingsService", "meeting-assistant/meetings/MeetingsService"),
      filename: moduleFile,
      options: [{ prefix: "acme" }],
      errors: [{ messageId: "id" }],
      output: service("MeetingsService", "acme/meetings/MeetingsService"),
    },
  ],
});
