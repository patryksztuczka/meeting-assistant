# 08 · Observability

When a request fails, someone has to see why. Spans and structured logs come almost for free when every service method is traced by construction.

## Rules

### obs.spans: service methods are `Effect.fn`

`Effect.fn("Name")` creates a span for every call and captures a stack frame at the call site. Use it for every service method and exported workflow. Use `Effect.fnUntraced` in hot inner loops and for helpers that are not a useful tracing boundary. A store adapter's operations carry no span of their own ([05](05-project-structure.md)).

```ts
// good
const sendBot = Effect.fn("MeetingsService.sendBot")(function* (owner: User, link: MeetingLink) {
  yield* Effect.annotateCurrentSpan({ "user.id": owner.id });
  // …
});

// bad: no span, no call-site frame
const sendBot = (owner: User, link: MeetingLink) =>
  Effect.gen(function* () {
    /* … */
  });
```

Extra arguments to `Effect.fn` act like `pipe`. Do not call `.pipe` on the resulting function. Declare the return type with `Effect.fn.Return<A, E>` when inference is not enough.

### obs.names: the span name is `<ServiceClass>.<method>`

```ts
Effect.fn("MeetingsService.listMeetings");
Effect.fn("MeetingsService.skipMeeting");
```

The name is a string literal (`@meeting-assistant/effect/effect-fn-name`, which can autofix it).

### obs.logs: constant message, structured fields

```ts
// good
yield * Effect.logInfo("Notetaker sent", { meetingId: meeting.id, owner: owner.id });

// bad: cannot be grouped or filtered
yield * Effect.logInfo("Sent a Notetaker to " + meeting.id + " for " + owner.id);
```

The first argument is a literal (`@meeting-assistant/effect/log-literal-message`). Loggers are installed as a set, and the minimum level is a reference:

```ts
Logger.layer([Logger.consoleJson, Logger.tracerLogger]);
Layer.succeed(References.MinimumLogLevel, "Info");
```

`console` output goes to Workers Logs, and to `.dev/logs/api.log` under `pnpm dev`. `Logger.consoleJson` gives one searchable JSON line per log in both.

### obs.errors: report at the boundary, once

Failures reach an `ErrorReporter` (`import { ErrorReporter } from "effect"`) at the HTTP server's built-in reporting boundary, or where `Effect.withErrorReporting` marks one. To send errors to a vendor, install one reporter layer in the composition root. Do not add `Effect.tapError(…)` reporting calls along the way: they duplicate reports and miss defects.

## Metrics

Metrics are not callable. Use `Metric.update`, `Metric.withAttributes` and `Effect.trackDuration`. OTLP export lives in `effect/observability` when you need it.

Source: `effect/AGENTS.md` (Using Effect.fn), `ai-docs/src/08_observability/`, `effect/src/Logger.ts`, `References.ts`, `ErrorReporter.ts`.
