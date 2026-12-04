# Transcripts

What was said in a Meeting. Transcripts turns a Bot Session's Recording into text with speaker names, finds text across the Meetings a Member has Access to, and deletes it all when the Retention period ends or someone deletes the Meeting.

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

### Finding it

**Search**:
Finding Segments by their words across the newest Transcript of every Meeting a Member has Access to, newest first (Transcripts ADR 0002).
_Avoid_: Query, lookup, find, full-text search (for the feature)

**Match**:
One Segment that Search found, with its Meeting, its Speaker, when it was said and a Snippet.
_Avoid_: Hit, result, occurrence

**Snippet**:
The words of a Match's Segment around the words searched for, with those words marked. It is part of the Segment, not a summary.
_Avoid_: Excerpt, highlight, preview, quote

### Removing it

**Delete**:
Removing a Meeting with its Recording, Transcript and Segments for good, all at once, when the Retention period has passed since the Meeting ended or when its Owner or an Admin deletes it. Never while a Bot Session of the Meeting is active. Search and reads no longer find it and there is no undo (Transcripts ADR 0001).
_Avoid_: Remove, archive, purge, hide

### Borrowed terms

**Meeting**, **Owner**, **Recording**, **Speaker Timeline**:
Owned by Meetings. A Transcript belongs to one Meeting and is made from one Bot Session's Recording and Speaker Timeline. See [Meetings](../meetings/GLOSSARY.md).

**Access**, **Share**:
Owned by Meetings. A Member reads a Transcript, or finds it in Search, only with Access to its Meeting. See [Meetings](../meetings/GLOSSARY.md).

**Retention period**:
Owned by Organization. For Transcripts, when a Meeting's Recording, Transcript and Segments are deleted. See [Organization](../organization/GLOSSARY.md).
