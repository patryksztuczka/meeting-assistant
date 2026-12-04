# A Meeting is identified by its Calendar Event's iCalUId

**Status:** accepted, 2026-12-04. The open risks below are still to be checked on real data.

One meeting reaches us as a separate Calendar Event in every invited Member's calendar, each with its own Graph id. It moves, its Meeting Link can change, and a daily meeting reuses the same link every day. Matching on link and time would split a moved meeting into two and merge every Occurrence of a daily one into one.

A Meeting that comes from the calendar is identified by its iCalUId, which Graph gives each Occurrence and each single Calendar Event. Copies that share an iCalUId are one Meeting, with one Owner and at most one Notetaker; a moved Meeting stays the same Meeting, and its Bot Session is Rescheduled. An Ad-hoc Meeting has no iCalUId and is never merged with a calendar Meeting.

## Consequences

- That copies in different calendars share an iCalUId is inferred from Graph's behaviour, not documented. Before relying on it, check on real data: copies in two Members' calendars, an external Google Meet invite, one moved Occurrence of a Series, an Occurrence a Member was invited to alone (an orphan), and a Series split with "this and following". A split is expected to give the later Occurrences new iCalUIds, and so new Meetings. If a check fails, a new ADR replaces this one.
- A Member who sends a Notetaker by link to a meeting that is also in the calendar gets a second Meeting, and a second Notetaker.

## Considered options

- Meeting Link and start time: breaks on every move and merges every Occurrence of a Series.
- Each calendar's Graph event id: one Meeting per invited Member, so one Notetaker per Member.
