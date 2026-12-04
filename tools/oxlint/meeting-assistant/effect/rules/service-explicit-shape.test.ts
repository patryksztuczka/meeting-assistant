import { tester } from "../../../rule-tester.ts";
import { serviceExplicitApiRule } from "./service-explicit-shape.ts";

const error = { messageId: "missingApi" };

tester.run("@meeting-assistant/effect/service-explicit-shape", serviceExplicitApiRule, {
  valid: [
    'import { Context, Effect } from "effect"; export class MeetingCatalog extends Context.Service<MeetingCatalog, { readonly find: (id: string) => Effect.Effect<number> }>()("meeting-assistant/meetings/MeetingCatalog") {}',
    'import { Context } from "effect"; export const Db = Context.Service<DbApi>("meeting-assistant/database/Db");',
    'const Context = { Service: () => () => class {} }; class X extends Context.Service<X>()("x") {}',
  ],
  invalid: [
    {
      code: 'import { Context, Effect } from "effect"; export class MeetingCatalog extends Context.Service<MeetingCatalog>()("meeting-assistant/meetings/MeetingCatalog", { make: Effect.succeed({}) }) {}',
      errors: [error],
    },
    {
      code: 'import { Context } from "effect"; class X extends Context.Service()("x") {}',
      errors: [error],
    },
  ],
});
