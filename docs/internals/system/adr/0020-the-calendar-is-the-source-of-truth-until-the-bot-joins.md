# The calendar is the source of truth until the Bot joins

**Status:** accepted, 2026-12-04.

Hosted notetakers often join a moved meeting at its old time. Microsoft documents the latency of event Change notifications as "unknown", notifications can be dropped, and a delta query reports an event that moved out of its window as Removed, exactly as it reports a deleted one. Anything we stored about a Calendar Event may be stale at the moment it matters.

Until the Bot is in the meeting, the calendar decides. A Change notification only says where to look; Calendar fetches the Calendar Event fresh from Graph. A Removed delta result means "fetch the event by id", never "cancelled". Two minutes before the start, before any container starts, the Bot Session runs the Pre-join check: if the start moved, it Reschedules and does not join; if the event is cancelled, the Bot Session ends `cancelled`; if the Meeting Link changed, the Bot joins the new one. Reconciliation of the next two hours runs every five minutes, so a meeting moved earlier is found even when its notification is lost.

## Consequences

- Once the Bot is in the meeting, calendar changes no longer move it; the Leave rules end it.
- One Member's copy disappearing is not the Meeting being cancelled while other Members still hold a copy.
- How an Attendee's copy of a cancelled meeting arrives, as a Cancelled event or as Removed, is still to be checked on real data.
- Every Pre-join check is one Graph read per Bot Session, made just before the start.

## Considered options

- Trust stored events and notifications: a dropped notification sends the Notetaker at the old time.
- Treat Removed as cancelled: a meeting moved out of the delta window would lose its Notetaker.
