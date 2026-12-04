# Meetings

Which meetings a Notetaker attends, for whom, and what happened when it tried. Meetings turns Calendar Events into Meetings, runs a Bot Session for each attempt to attend, keeps the Recording and the Speaker Timeline the Bot produces, and decides who has Access to each Meeting.

## Language

### Meetings

**Meeting**:
One meeting a Notetaker may attend. It is either a Calendar Event or Occurrence with a Meeting Link, counted once however many Members' calendars hold a copy because the copies share an iCalUId (Meetings ADR 0003), or an Ad-hoc Meeting. A private Calendar Event never becomes a Meeting.
_Avoid_: Event, call, appointment, session, occurrence

**Ad-hoc Meeting**:
A Meeting a Member sends a Notetaker to by its Meeting Link alone, when the link matches no calendar Meeting about to start and no Meeting of theirs that a Notetaker is still attending (Meetings ADR 0003). It has no Calendar Event behind it, and the Member who sent it is its Owner.
_Avoid_: Manual meeting, instant meeting, one-off

**Meeting Link**:
The address a Notetaker opens to join: a Microsoft Teams join link or a Google Meet link, found in a Calendar Event or given for an Ad-hoc Meeting. A Calendar Event without one never becomes a Meeting.
_Avoid_: Join URL, meeting URL, invite link, URL

**Platform**:
The service a Meeting runs on, Microsoft Teams or Google Meet, known from its Meeting Link.
_Avoid_: Provider, app, vendor, service

**Owner**:
The Member a Meeting's Notetaker attends for and is named after: the Organizer if they are a Member, otherwise the first Member Attendee who accepted, otherwise the first who has not declined. A Calendar Event with none of these never becomes a Meeting. An Owner who leaves the Organization stays the Owner of their Meetings.
_Avoid_: Host, organizer, creator, requester

**Bot Policy**:
A Member's choice of which of their Meetings get a Notetaker: all, only the ones they organize, or none. Until a Member chooses, the Organization's Default Bot Policy applies. It stops applying when the Member leaves the Organization.
_Avoid_: Preference, auto-join, opt-out, notetaker setting

**Skip**:
A Member's choice that one Meeting gets no Notetaker, which leaves their Bot Policy as it is.
_Avoid_: Opt out, exclude, cancel (that ends a Bot Session)

**Access**:
A Member's right to read a Meeting and its Transcript. The Owner and every Member the Calendar Event invites who has not declined have it from the start; anyone else needs a Share. Only a current Member has Access, and an Admin has no more of it than any other Member (Meetings ADR 0007).
_Avoid_: Permission, visibility, ACL, rights

**Share**:
Access a Meeting's Owner gives another Member for that Meeting. Unsharing takes it back. A Share goes only to a Member, and only the Owner shares or unshares (Meetings ADR 0007).
_Avoid_: Invite, grant, public link

### The Bot

**Bot**:
The program that attends a Meeting: a browser that opens the Meeting Link as a Guest, records the audio and notes who speaks (Meetings ADR 0001). It runs in a container its Bot Session starts.
_Avoid_: Recorder, agent, assistant, media bot, notetaker (for the program)

**Notetaker**:
The Bot as people in the meeting see it: a Guest named after its Owner by the Notetaker name template. Anything a user reads says Notetaker; code says Bot.
_Avoid_: Bot (in text a user reads), recorder, AI assistant

**Guest**:
Someone who joins a meeting through its Meeting Link without signing in to the Platform. The Notetaker always joins as one. Not an Entra guest, which is an Organization term.
_Avoid_: Anonymous user, external participant, visitor

**Lobby**:
Where a Platform holds a Guest until someone in the meeting lets them in.
_Avoid_: Waiting room, pre-join screen

**Admitted**:
Let in from the Lobby by someone in the meeting.
_Avoid_: Accepted, approved, let through

**Denied**:
Refused entry from the Lobby by someone in the meeting, as opposed to never Admitted before the Lobby timeout. The Platform tells the Guest, and the Bot Session ends not admitted.
_Avoid_: Rejected, declined, kicked out

### Bot Sessions

**Bot Session**:
One attempt of the Bot to attend a Meeting, from the moment it is scheduled until it ends. A rejoin after a lost container stays in the same Bot Session; sending a Notetaker again after one ended starts a new Bot Session, and so does a calendar Meeting moving to a later start after its last Bot Session ended not admitted or failed (Meetings ADR 0006).
_Avoid_: Session (alone: that is Identity's), job, run, bot instance

**Bot Session state**:
Where a Bot Session is: `scheduled`, `starting`, `in_lobby`, `recording`, `processing` or `done`, or one of the endings `not_admitted`, `failed` and `cancelled`.
_Avoid_: Status, phase, stage, step

**Not admitted**:
The ending of a Bot Session whose Notetaker was never Admitted: it waited out the Lobby timeout, or someone in the meeting Denied it. The Bot worked; nobody let it in. Its State history says which.
_Avoid_: Rejected, timed out, failed

**Failed**:
The ending of a Bot Session that could not do its work, such as a Bot that could not open the Meeting Link or a Recording that could not be transcribed. The reason stays in its State history.
_Avoid_: Errored, crashed, broken

**Cancelled**:
The ending of a Bot Session stopped before it finished: by a Member, by a Skip, by its Owner's Bot Policy, or because its Calendar Event was cancelled or no longer makes a Meeting.
_Avoid_: Aborted, stopped, deleted, skipped

**Reschedule**:
Moving a Bot Session that is not yet recording to its Meeting's new start after the Calendar Event moved. A Notetaker that was starting or waiting in the Lobby leaves, and the Bot Session is scheduled again for the new start. It stays the same Bot Session (Meetings ADR 0006).
_Avoid_: Move (for a Bot Session), rebook, re-create

**Pre-join check**:
Fetching a Meeting's Calendar Event fresh from Microsoft just before its Bot Session starts a container, to catch a move, a cancellation or a new Meeting Link (root ADR 0020).
_Avoid_: Final sync, last-minute check, preflight

**State history**:
The timed record of a Bot Session's state changes, Reschedules and calendar updates, each with its reason. It is how a Member learns what happened to a Meeting.
_Avoid_: Log, audit log, events, timeline

### What the Bot records

**Recording**:
The audio of one Bot Session, kept as Audio Chunks. After a rejoin it is every chunk from every container the Bot Session ran.
_Avoid_: Audio file, capture, media, recording file

**Audio Chunk**:
A short piece of a Recording, uploaded as soon as it is complete, so a lost container costs at most one chunk (root ADR 0018).
_Avoid_: Segment (a Transcripts term), part, fragment, file

**Speaker Timeline**:
The Bot's notes of who was speaking and when, read from the names the Platform shows in the meeting. Transcripts names Speakers from it.
_Avoid_: Speaker log, diarization, participant list, timeline (alone)

### Borrowed terms

**Member**:
Owned by Organization. For Meetings, the person an Owner, a Bot Policy or a Skip belongs to. See [Organization](../organization/GLOSSARY.md).

**Calendar Event**, **Occurrence**, **Organizer**, **Attendee**:
Owned by Calendar. Meetings reads them to decide which Meetings exist and who owns each. See [Calendar](../calendar/GLOSSARY.md).
