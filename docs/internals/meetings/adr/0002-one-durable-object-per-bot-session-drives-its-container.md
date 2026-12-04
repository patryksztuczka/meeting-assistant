# One Durable Object per Bot Session drives its container

**Status:** accepted, 2026-12-04.

A Bot Session lives for one or two hours. It needs an alarm to start, a Lobby timeout, a heartbeat from the Bot, and someone to start a new container when the old one disappears. A Worker request ends long before that, and Cloudflare restarts container hosts on an irregular cadence with no promised grace period, so whatever drives the Bot must outlive both the request and the container.

Each Bot Session has one Durable Object, addressed by the Bot Session's id. Its alarm starts the Bot's container with the Durable Object Container API, `ctx.container.start()` under the `durable_object` scheduling policy, and watches it with `monitor()`. It is the only writer of the Bot Session's state and State history; everything else reads them. When the heartbeat stops or the container exits mid-meeting, it starts a new container that rejoins the meeting in the same Bot Session, and the Audio Chunks already uploaded stay part of the Recording.

It is one per Bot Session, not one per Meeting, because a Meeting can have several attempts, such as a Notetaker sent again after one ended `not_admitted`. A new attempt starts with its own alarm and storage and inherits no timer from the last one.

## Consequences

- Our own deploys restart the Durable Object but leave a running container alone. On start, a Durable Object whose `ctx.container.running` is true re-attaches `monitor()` and its inactivity timeout instead of starting another container, and the protocol between it and the Bot must work across two versions of our code.
- `start()` returns before the Bot is ready, so readiness is polled.
- The `durable_object` scheduling policy is in public beta. A breaking change there lands in this one class.
- Crash recovery is not optional: it is the normal path whenever a host restarts.

## Considered options

- The `@cloudflare/containers` package: deprecated in favour of the Durable Object Container API.
- One Durable Object per Meeting: a second attempt would share the first one's alarms and storage, and every timer would need to know which attempt it belongs to.
- A Queue and Cron Triggers without a Durable Object: nothing would hold the timers or be the single writer of the state.
