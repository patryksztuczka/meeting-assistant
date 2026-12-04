# Transcripts deletes a Meeting: storage first, the Meeting row last

**Status:** accepted, 2026-12-04.

A Delete spans two contexts and two stores. Meetings keeps the Recording (Audio Chunks and the Speaker Timeline in R2) and the Meeting, its Bot Sessions and Shares in Postgres. Transcripts keeps the raw speech-to-text result in R2 and the Transcript and its Segments in Postgres. R2 and Postgres share no transaction, and the context map lets Transcripts call Meetings but never the other way round.

`DeletionService` in Transcripts runs every Delete, both `deleteMeeting` and the daily retention sweep. It asks Meetings which Meeting may go, then deletes in this order: the Recording of every Bot Session (through `MeetingsService.removeRecordings`), the raw speech-to-text results, the Transcripts and Segments, and last the Meeting row (through `MeetingsService.removeMeeting`), which takes the Bot Sessions, State history, Shares and attendees with it. Each step deletes what is there and succeeds when nothing is, so a run that stopped anywhere leaves the Meeting row behind, and the next run, a retry or the next sweep, finds it and finishes. The row delete is conditional: if a Bot Session became active in the meantime, the Meeting stays and the caller hears that its Notetaker is busy.

Meetings decides who may delete and when. The Owner or an Admin may delete; another Member with Access is refused, and a caller without Access is told there was nothing to delete, so a Meeting's existence does not leak. A Meeting with an active Bot Session is never deleted, and neither is a calendar Meeting before its end, because the planner would make it again from its Calendar Event and send a new Notetaker. The deletion lookups (`findDeletionTarget`, `findEndedBefore`) ignore Access on purpose: they return only ids, the Owner, the end and Bot Session states, never what a Member reads, so Meetings ADR 0007 still holds for every read that shows a Meeting.

Retention counts from the Meeting's end, or from its last Bot Session's end for an Ad-hoc Meeting, which has none. The sweep reads the Retention period from the Organization Policy on every run, so a changed period applies on the next one.

## Consequences

- After a crash mid-Delete, a Meeting can be readable without its Recording or Transcript until the retry. Its Transcript reads as missing, never as broken audio.
- An Admin can delete any Meeting, including one they cannot read.
- A later change to a past Calendar Event can make an empty Meeting for it again. It has no Bot Session and the next sweep deletes it.
- Anything new that stores what was said must get a delete step in `DeletionService` before the Meeting row goes.

## Considered options

- Meetings runs the Delete and calls Transcripts through a port that Transcripts implements: Delete and the Retention period would move out of Transcripts, and the port is a call against the context map's direction.
- Delete the Postgres rows first: a crash between the two would leave audio in R2 that nothing points to and nothing would ever find again.
- Delete the Recording as soon as the Transcript is done: the orchestrator's decision on #8 keeps it until the Retention period, so a Transcript can be made again with a better model.
