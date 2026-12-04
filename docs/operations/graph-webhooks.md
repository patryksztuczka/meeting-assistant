# Graph change notifications

Calendar keeps each Member's Calendar Events current in two ways (Calendar ADR 0001). Reconciliation reads every calendar on a schedule: the next two hours every five minutes, the next fifteen days every hour. Change notifications from Microsoft Graph tell the api about a change within about a minute, so a moved meeting reaches its Bot Session long before the next Reconciliation. Without notifications everything still works, only later.

This page is about the notifications: what Graph needs from a deployment, how the api answers, and how to check that it works.

## What Graph needs

- **A public HTTPS origin.** Graph posts to a URL it can reach on the internet over HTTPS with a valid certificate. The api uses `GRAPH_NOTIFICATION_ORIGIN`, and falls back to `AUTH_BASE_URL` when that one starts with `https://`. With neither, no Graph Subscription is created and Calendar runs on Reconciliation alone. That is `pnpm dev` without a tunnel.
- **The Connection.** The app needs the `Calendars.Read` application permission, given through Admin Consent ([register the Entra app](entra-app.md)). Graph refuses a subscription to a mailbox the app cannot read.
- **An answer within three seconds.** Graph slows down or drops notifications to an endpoint that answers late or with errors. The routes only check the batch and put jobs on the Sync jobs queue, so they answer in milliseconds.

To try notifications from a local stack, run a tunnel to the api port (`node scripts/dev.mjs ports` prints it) and set `GRAPH_NOTIFICATION_ORIGIN` in `.env.local` to the tunnel's HTTPS origin.

## The routes

Each Graph Subscription names two URLs on the notification origin:

| Route                           | Graph sends                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------- |
| `POST /api/graph/notifications` | Change notifications: an event in a Member's calendar was created, updated or deleted |
| `POST /api/graph/lifecycle`     | Lifecycle notifications: `missed`, `subscriptionRemoved`, `reauthorizationRequired`   |

Neither route needs a Session. Graph has no User; the `clientState` below is what proves a notification is ours.

**Validation.** When the api creates a Graph Subscription, Graph first posts to both URLs with a `validationToken` query parameter and expects the token back as `text/plain` with status 200 within ten seconds. The routes do that before anything else. If validation fails, Graph refuses to create the subscription and the job that asked for it fails and retries.

**Answers.** A batch the api can read gets `202`, also when it drops every notification in it. A body that is not Graph's notification JSON gets `400`.

## clientState

Every Graph Subscription gets its own `clientState`: 32 random bytes, base64url. Graph sends it back in every notification. The api stores only its SHA-256 in `graph_subscriptions."clientStateHash"`, so the database holds nothing a forger could replay.

A notification is accepted only when its subscription id is in `graph_subscriptions` and the SHA-256 of its `clientState` matches. Anything else is dropped and logged as `Graph notifications dropped: unknown subscription or clientState`, and the route still answers `202`, so a forged notification cannot make Graph retry. The payload is never trusted either: an accepted notification only queues a job that fetches the event by id from Graph.

## Lifecycle

The far Reconciliation cron (`7 * * * *`) queues a `KeepSubscription` job for each Member who needs one:

- a Member without a subscription gets one on `users/<object id>/events` for `created,updated,deleted`, expiring in 6 days 20 hours, just under Graph's 7-day limit for events;
- a subscription that expires within 48 hours is renewed; if Graph no longer knows it, a new one is created;
- a Member who left, or whose mailbox Graph cannot read, loses theirs.

Lifecycle notifications:

| Graph says                | The api queues                                                        |
| ------------------------- | --------------------------------------------------------------------- |
| `missed`                  | near and far Reconciliation of that Member, which reread the calendar |
| `subscriptionRemoved`     | a new subscription, then a far Reconciliation                         |
| `reauthorizationRequired` | a reauthorization of the subscription                                 |

Graph sends `subscriptionRemoved` and `reauthorizationRequired` when consent is revoked or the app's access changes. After a revoked consent, subscriptions only come back once an Admin connects Microsoft 365 again.

## See what is subscribed

- **From the assistant.** An Admin asks "List the Members." (the `listMembers` tool). Each Member's calendar status says whether Change notifications are on for them.
- **In the database.** `select "memberId", "id", "expiresAt", "renewedAt" from "graph_subscriptions" order by "expiresAt";` One row per Member with a subscription. An `expiresAt` in the past means the hourly upkeep is not running or keeps failing: look for `Cron run failed` and failing `KeepSubscription` jobs in the Worker logs and the Sync jobs dead-letter queue.
- **In Graph.** With an app-only token, `GET https://graph.microsoft.com/v1.0/subscriptions` lists the subscriptions this app created, with their `resource`, `notificationUrl` and `expirationDateTime`. A `notificationUrl` that points at an old origin means `GRAPH_NOTIFICATION_ORIGIN` changed: Graph keeps posting there until the subscription is removed, and the upkeep only creates new subscriptions for Members who have none.

## What only a deployment can show

Notifications need a real tenant and a public origin, so the test suite drives these routes with the fake Microsoft 365 instead. On a deployed stage, check that Graph validates both URLs, that a move in Outlook reaches the Meeting within a minute or two, and that revoking and granting consent again brings the subscriptions back.
