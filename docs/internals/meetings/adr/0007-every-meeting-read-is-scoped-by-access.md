# Every Meeting read is scoped by Access

**Status:** accepted, 2026-12-04.

A Member reads a Meeting and its Transcript when they have Access. That means they are a current Member, and they own the Meeting, were invited and did not decline, or were given a Share. Transcripts asks Meetings for Access and never reads Meetings' tables. Meetings may not read Organization's `members` table either, so the rule has two halves. Organization knows who is a current Member. Meetings knows who owns, was invited to or was given a Share of each Meeting.

The Meeting store has no read that ignores Access. `findMeeting` and `listMeetings` take the reader and return only the Meetings that reader owns, was invited to without declining, or was given a Share of. That predicate is one SQL fragment in `packages/database`. Before it asks the store, `MeetingsService` checks the reader against the Organization snapshot. One private function does that check, and `getMeeting`, `listMeetings`, `requireAccess` and every Owner-only operation call it. A new read on the store gets the predicate whether or not its author knew about Access.

Only the Owner shares and unshares, just as only the Owner cancels a Notetaker or skips a Meeting. Another Member with Access who tries gets `NotMeetingOwnerError`. A Share goes to a current Member, named by email address. An Admin sees only the Meetings they own, were invited to or were given a Share of, like any other Member. The owner may change either rule later.

## Consequences

- Every Meeting read also reads the Organization snapshot.
- A Member who leaves loses Access to every Meeting at once, including their own. If Directory sync brings them back, their Access and Shares come back too.
- The planner stops rewriting a Meeting's attendees once its Notetaker records (Meetings ADR 0006). From then on, only a Share adds Access.
- A User whom Directory sync has not made a Member yet can neither send a Notetaker nor read a Meeting until they are one, so nobody owns a Meeting they cannot read.

## Considered options

- An unscoped `findMeeting(id)` and a pure `hasAccess` check in the service: the next read added to the service could skip the check, and `listMeetings` would need a second query kept in step with the rule by hand.
- Joining `members` in the Access query: one statement, but Meetings would read Organization's table.
