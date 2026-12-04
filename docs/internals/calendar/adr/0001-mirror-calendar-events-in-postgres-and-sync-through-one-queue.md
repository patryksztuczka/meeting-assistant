# Mirror Calendar Events in Postgres and sync them through one queue

**Status:** accepted, 2026-12-04.

Meetings needs every Member's copy of a meeting at once to pick its Owner and Meeting Link, and it needs them again every five minutes, before each start and when a Member changes their Bot Policy. Asking Graph each time costs one call per Member per meeting and fails whenever Graph throttles us. Graph also gives us no ordering: Change notifications arrive late, twice or not at all, and two Members' copies of one meeting change at the same moment.

Calendar keeps a copy of every Member's Calendar Events in Postgres, one row per Member and Graph event id. Every write first bumps a revision on the row of its iCalUId, inside the same transaction, so writers of one iCalUId queue behind that row's lock and revisions follow commit order. A planner that reads the copies and the revision in one statement knows which revision it planned from, and a later sweep can tell what changed since. A copy is written only when its content changed, so a duplicate notification writes nothing and bumps nothing.

Change notifications, lifecycle notifications, Reconciliation, Graph Subscription upkeep and Directory sync all become jobs on one queue, the Sync jobs. The webhook only checks the notification and queues; every job fetches fresh from Graph. After a write, Calendar puts a `CalendarEventsChanged` job with the changed iCalUIds on the same queue and knows nothing of who reads it. Each context owns its job schemas and its publisher port; one adapter serves all of them on one queue, and one consumer decodes the union by tag.

## Consequences

- A copy in Postgres can be stale. Root ADR 0020 still holds: the Pre-join check fetches the copies by id, and Reconciliation of the next two hours runs every five minutes.
- One queue means one retry policy and one dead-letter queue for three contexts. A context that needs a different policy gets its own queue and a new ADR.
- Calendar keeps the URLs found in an event's body, never the body, and keeps no subject for a private event.
- Old copies are forgotten a week after they end, so the table grows with the number of Members, not with time.

## Considered options

- Read Graph on demand: a Graph call per Member per meeting on every plan, and no way to tell what changed.
- One Durable Object per Member's calendar: per-Member ordering for free, but the delta link and the events would live in two stores, and every Directory sync would have to create and delete objects.
- One queue per context: three sets of identical settings and three consumers, for no difference in behaviour.
