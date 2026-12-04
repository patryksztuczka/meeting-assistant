# A Meeting is identified by its Calendar Event's iCalUId

**Status:** accepted, 2026-12-04. The open risks below are still to be checked on real data.

One meeting reaches us as a separate Calendar Event in every invited Member's calendar, each with its own Graph id. It moves, its Meeting Link can change, and a daily meeting reuses the same link every day. Matching on link and time would split a moved meeting into two and merge every Occurrence of a daily one into one.

A Meeting that comes from the calendar is identified by its iCalUId, which Graph gives each Occurrence and each single Calendar Event. Copies that share an iCalUId are one Meeting, with one Owner and at most one Notetaker; a moved Meeting stays the same Meeting, and its Bot Session is Rescheduled.

A Notetaker sent by Meeting Link alone reuses the calendar Meeting with that link when one starts within 60 minutes of now, so the same meeting never gets a second Notetaker. It also reuses a Meeting of the same Owner with that link whose Bot Session is still active, however long ago it started, so a long meeting does not get a second Notetaker while the first one attends. Only when no such Meeting exists does it become an Ad-hoc Meeting, which has no iCalUId and is never merged with a calendar Meeting later. Sixty minutes covers a meeting that started late or is about to start, and stays short enough that a daily meeting's next Occurrence is not picked by mistake.

## Consequences

- That copies in different calendars share an iCalUId is inferred from Graph's behaviour, not documented. Before relying on it, check on real data: copies in two Members' calendars, an external Google Meet invite, one moved Occurrence of a Series, an Occurrence a Member was invited to alone (an orphan), and a Series split with "this and following". A split is expected to give the later Occurrences new iCalUIds, and so new Meetings. If a check fails, a new ADR replaces this one.
- A link sent more than 60 minutes before or after a calendar Meeting's start makes an Ad-hoc Meeting. If the calendar Meeting's own Bot Session then runs, the meeting gets two Notetakers.

## Considered options

- Meeting Link and start time: breaks on every move and merges every Occurrence of a Series.
- Each calendar's Graph event id: one Meeting per invited Member, so one Notetaker per Member.
