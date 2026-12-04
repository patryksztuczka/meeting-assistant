# Plan each iCalUId with a compare-and-set, and let the Bot Session reconcile against its Meeting

**Status:** accepted, 2026-12-04.

A calendar Meeting changes when any Member's copy changes, when a Member changes their Bot Policy or Skips it, and when the Organization Policy changes. These arrive concurrently, from different jobs, and any of them can be lost. Meanwhile the Bot Session's Durable Object is the only writer of its state (Meetings ADRs 0002 and 0004) and must react to a move or a cancellation without a second writer.

One pure function plans a Meeting from all copies sharing an iCalUId, the Organization snapshot, the Members' Bot Policies and their Skips. Meetings writes the result with a compare-and-set on a plan row per iCalUId that records the calendar revision and Organization version it was planned from; a planner that loses the race reads again and tries once more. A sweep every five minutes replans any iCalUId whose revision or Organization version moved since it was planned, which covers a lost `CalendarEventsChanged` job, a failed one and every policy change.

The plan lands on the Meeting row: start, Meeting Link, Notetaker name and whether to attend. The planner never changes a Bot Session after creating it. The Durable Object reads the Meeting's fields with its Bot Session, as it already reads the Meeting's end, and the pure `step` decides whether to Reschedule, update or cancel. The Pre-join check is a command `step` issues two minutes before the start: the driver asks Meetings to fetch the copies fresh and replan, then steps again against the new row. A Graph failure there still starts the Bot on time with the stored Meeting.

A Notetaker that was starting or waiting in the Lobby when its Meeting moved more than two minutes later, or got a new Meeting Link, leaves, and the Bot Session goes back to `scheduled`. A Meeting whose last Bot Session ended not admitted or failed gets a new Bot Session when it moves to a later start. One that ended done, or that its Owner cancelled, gets none until a Member sends one.

## Consequences

- Once a Bot Session reaches `recording`, the planner leaves its Meeting alone, so its Owner and Access never move (root ADR 0020).
- The object needs Graph credentials and the Calendar and Organization layers to run the Pre-join check.
- An Organization Policy change reaches existing Meetings within five minutes, not at once.

## Considered options

- The planner sends Reschedule and Cancel messages to the Bot Session: the rule splits between planner and `step`, out-of-order messages need sequence numbers, and a lost message needs its own repair.
- A one-minute cron for the Pre-join check: it cannot hit two minutes before every start.
