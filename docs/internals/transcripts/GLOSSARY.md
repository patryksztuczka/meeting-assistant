# Transcripts

What was said in a Meeting and who may read it. Transcripts turns a Bot Session's Recording into text with speaker names, decides who has Access, finds text across Meetings, and deletes it all when the Retention period ends or someone deletes the Meeting.

## Language

### The text

**Transcript**:
The text of what was said in one Meeting, made from one Bot Session's Recording and split into Segments. Making it again replaces it.
_Avoid_: Notes, minutes, summary, captions, subtitles

**Segment**:
One stretch of speech by one Speaker, with its start, its end and its text.
_Avoid_: Line, utterance, cue, entry, chunk (an Audio Chunk is audio)

**Speaker**:
Who said a Segment: a name from the Speaker Timeline, or a Speaker label when no name matched. A Speaker is a name, not a Member.
_Avoid_: Participant, attendee, voice, user

**Speaker label**:
The anonymous mark, such as "speaker 1", that speech-to-text gives each voice it tells apart. Labels are numbered afresh in every request, so they mean something only within one transcription of a whole Recording (root ADR 0018).
_Avoid_: Speaker id, voice id, speaker number

**Speaker naming**:
Matching Speaker labels to names in the Speaker Timeline by when each voice spoke.
_Avoid_: Speaker identification, attribution, diarization

### Who may read it

**Access**:
A Member's right to read a Meeting and its Transcript. The Owner and every Member who is an Attendee of the Meeting's Calendar Event have it from the start; anyone else needs a Share.
_Avoid_: Permission, visibility, ACL, rights

**Share**:
Access one Member gives another for one Meeting. Unsharing takes it back. A Share goes only to a Member.
_Avoid_: Invite, grant, public link

**Delete**:
Removing a Meeting's Recording, Transcript and Segments for good, all at once, when the Retention period ends or when someone deletes the Meeting. Search no longer finds it and there is no undo.
_Avoid_: Remove, archive, purge, hide

### Borrowed terms

**Meeting**, **Owner**, **Recording**, **Speaker Timeline**:
Owned by Meetings. A Transcript belongs to one Meeting and is made from one Bot Session's Recording and Speaker Timeline. See [Meetings](../meetings/GLOSSARY.md).

**Attendee**:
Owned by Calendar. For Transcripts, a Member the Meeting's Calendar Event invites has Access. See [Calendar](../calendar/GLOSSARY.md).

**Member**, **Retention period**:
Owned by Organization. Access and Shares are for Members; the Retention period says when Transcripts deletes. See [Organization](../organization/GLOSSARY.md).
