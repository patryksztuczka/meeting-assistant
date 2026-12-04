import { tester } from "../../../rule-tester.ts";
import { logLiteralMessageRule } from "./log-literal-message.ts";

const error = { messageId: "dynamicMessage" };

tester.run("@meeting-assistant/effect/log-literal-message", logLiteralMessageRule, {
  valid: [
    'import { Effect } from "effect"; Effect.logInfo("Meeting completed", { meetingId, listId });',
    'import { Effect } from "effect"; Effect.logWarning(`Reference source unavailable`);',
    'import { Effect } from "effect"; Effect.log();',
    "const Effect = { logInfo: (m) => m }; Effect.logInfo(message);",
  ],
  invalid: [
    {
      code: 'import { Effect } from "effect"; Effect.logInfo("Completed meeting for " + meetingId);',
      errors: [error],
    },
    { code: 'import { Effect } from "effect"; Effect.logWarning(errorMessage);', errors: [error] },
    {
      code: 'import { Effect } from "effect"; Effect.logError(`Failed for ${meetingId}`);',
      errors: [error],
    },
  ],
});
