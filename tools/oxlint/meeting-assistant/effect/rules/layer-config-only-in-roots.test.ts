import { tester } from "../../../rule-tester.ts";
import { layerConfigOnlyInRootsRule } from "./layer-config-only-in-roots.ts";

const error = { messageId: "notRoot" };

tester.run("@meeting-assistant/effect/layer-config-only-in-roots", layerConfigOnlyInRootsRule, {
  valid: [
    {
      code: "export const AppLayer = Layer.mergeAll(A.layer).pipe(Layer.provide(Database.layerConfig));",
      filename: "apps/api/src/app.layer.ts",
    },
    {
      code: "export default class Api extends Worker { layer = AppLayer.pipe(Layer.provide(Database.layerConfig)); }",
      filename: "apps/infra/src/worker.ts",
    },
    {
      code: "program.pipe(Effect.provide(Database.layerConfig));",
      filename: "apps/cli/src/commands/migrate.ts",
    },
    {
      code: "program.pipe(Effect.provide(Database.layerConfig), NodeRuntime.runMain);",
      filename: "apps/cli/src/main.ts",
    },
    {
      code: 'export const layerConfig = PgClient.layerConfig({ url: Config.Redacted("DATABASE_URL") });',
      filename: "packages/database/src/database.layer.ts",
    },
    {
      code: 'class A { static readonly layerConfig = Layer.unwrap(Effect.map(Config.Number("X"), (x) => A.layer({ x }))); }',
      filename: "packages/core/src/meetings/meetings.service.ts",
    },
    {
      code: "const x = Database.layer({ url, maxConnections: 2 });",
      filename: "packages/core/src/meetings/meetings.service.test.ts",
    },
  ],
  invalid: [
    {
      code: 'layer(MeetingsService.layer.pipe(Layer.provide(Database.layerConfig)))("x", (it) => {});',
      filename: "packages/core/src/meetings/meetings.service.test.ts",
      errors: [error],
    },
    {
      code: "class A { static readonly layer = this.layerNoDeps.pipe(Layer.provide(Database.layerConfig)); }",
      filename: "packages/core/src/meetings/meetings.service.ts",
      errors: [error],
    },
    {
      code: "program.pipe(Effect.provide(Database.layerConfig));",
      filename: "apps/cli/src/commands/migrate.ts",
      options: [{ allow: ["apps/cli/src/main.ts"] }],
      errors: [error],
    },
  ],
});
