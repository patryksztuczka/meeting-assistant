# Calendar

Every Member's Microsoft 365 calendar, copied from Microsoft Graph and kept current. Calendar knows events and who they invite; it does not decide which of them a Notetaker attends. Microsoft 365 is the only calendar source in v1 (root ADR 0019).

## Language

### Events

**Calendar Event**:
One event in one Member's Microsoft 365 calendar, as Graph returns it: its time, its Organizer, its Attendees, its location and its body. Three invited Members means three Calendar Events, one in each calendar.
_Avoid_: Event (outside Calendar), appointment, invite, booking, meeting (a Meetings term)

**iCalUId**:
The identifier Graph gives one Occurrence or single Calendar Event, expected to be the same in every Attendee's calendar. Meetings counts copies that share it as one Meeting (Meetings ADR 0003).
_Avoid_: Event id (each calendar's copy has its own), uid, ical id

**Series**:
A recurring Calendar Event: the pattern its Occurrences come from. A Series is never attended itself, only its Occurrences are.
_Avoid_: Recurring meeting, series master (outside code that talks to Graph), recurrence

**Occurrence**:
One dated instance of a Series, with its own iCalUId. Moving or cancelling one Occurrence leaves the others alone.
_Avoid_: Instance, exception, repeat

**Organizer**:
The person who sent a Calendar Event's invitations. The Organizer may be outside the Organization.
_Avoid_: Host, owner (a Meetings term), creator, sender

**Attendee**:
A person a Calendar Event invites, with their response: accepted, tentative, declined or none yet. An Attendee may be outside the Organization.
_Avoid_: Participant, invitee, guest, recipient

**Private event**:
A Calendar Event its Organizer marked private. Calendar keeps its time and Attendees but never its subject.
_Avoid_: Confidential, hidden, personal event

**Cancelled event**:
A Calendar Event its Organizer called off.
_Avoid_: Deleted event, removed event

**Removed**:
A delta result saying a Calendar Event left the window being synced, because it was deleted or because it moved out of the window. It never means cancelled: the event is fetched by id to find out which (root ADR 0020).
_Avoid_: Deleted, cancelled, gone

### Keeping current

**Graph Subscription**:
Graph's standing promise to send Change notifications for one Member's calendar. It expires within days, so it is renewed before it does and recreated when it is lost.
_Avoid_: Subscription (alone), webhook, watch, hook

**Change notification**:
Graph's message that something in a Member's calendar changed. It only says where to look: the Calendar Event is always fetched fresh from Graph.
_Avoid_: Webhook, push, callback, event

**Reconciliation**:
Reading Members' calendars from Graph on a schedule and comparing them with what Calendar holds, so a change no Change notification reported is still found.
_Avoid_: Resync, poll, sweep, refresh, full sync

**Sync job**:
One piece of background work that keeps Calendar Events, Members or Meetings current, such as reading one Member's calendar, renewing a Graph Subscription or running a Directory sync. Every Sync job waits in one queue and is retried on its own (Calendar ADR 0001).
_Avoid_: Task, sync, background job, message

### Borrowed terms

**Member**:
Owned by Organization. For Calendar, a person whose calendar is read, with one Graph Subscription each. See [Organization](../organization/GLOSSARY.md).
