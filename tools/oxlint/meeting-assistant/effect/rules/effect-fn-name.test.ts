import { tester } from "../../../rule-tester.ts";
import { effectFnNameRule } from "./effect-fn-name.ts";

const inService = (body: string): string =>
  `import { Context, Effect, Layer } from "effect"; class MeetingMatcher extends Context.Service<MeetingMatcher, Shape>()("id") { static readonly layer = Layer.effect(MeetingMatcher, Effect.gen(function* () { ${body} })) }`;

tester.run("@meeting-assistant/effect/effect-fn-name", effectFnNameRule, {
  valid: [
    inService(
      'const match = Effect.fn("MeetingMatcher.match")(function* (sample) {}); return MeetingMatcher.of({ match });',
    ),
    inService(
      'return MeetingMatcher.of({ match: Effect.fn("MeetingMatcher.match")(function* (sample) {}) });',
    ),
    'import { Effect } from "effect"; export const compactLedger = Effect.fn("LedgerCompaction.run")(function* () {});',
    {
      code: inService('const match = Effect.fn("anything")(function* () {});'),
      options: [{ matchEnclosing: false }],
    },
    "const Effect = { fn: (f) => f }; const x = Effect.fn(function* () {});",
  ],
  invalid: [
    {
      code: inService("const match = Effect.fn(function* (sample) {});"),
      errors: [{ messageId: "missing" }],
      output: inService('const match = Effect.fn("MeetingMatcher.match")(function* (sample) {});'),
    },
    {
      code: inService('const match = Effect.fn("matching")(function* (sample) {});'),
      errors: [{ messageId: "mismatch" }],
      output: inService('const match = Effect.fn("MeetingMatcher.match")(function* (sample) {});'),
    },
    {
      code: 'import { Effect } from "effect"; const run = Effect.fn(function* () {});',
      errors: [{ messageId: "missing" }],
    },
    {
      code: 'import { Effect } from "effect"; const run = Effect.fn(spanName)(function* () {});',
      errors: [{ messageId: "nonLiteral" }],
    },
  ],
});
