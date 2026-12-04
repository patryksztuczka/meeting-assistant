import { tester } from "../../../rule-tester.ts";
import { noTryInTestsRule } from "./no-try-in-tests.ts";

const error = { messageId: "tryInTest" };

const tryCatch = "try { await complete(meeting); } catch (cause) { refusal = cause; }";

tester.run("@meeting-assistant/effect/no-try-in-tests", noTryInTestsRule, {
  valid: [
    { code: tryCatch, filename: "packages/core/src/identity/identity.persistence.ts" },
    {
      code: tryCatch,
      filename: "packages/core/src/identity/a.test.ts",
      options: [{ tests: ["**/*.spec.ts"] }],
    },
  ],
  invalid: [
    { code: tryCatch, filename: "packages/core/src/identity/a.test.ts", errors: [error] },
    {
      code: tryCatch,
      filename: "packages/core/src/identity/a.spec.ts",
      options: [{ tests: ["**/*.spec.ts"] }],
      errors: [error],
    },
  ],
});
