# Record audio in chunks, transcribe it whole, name speakers from the Speaker Timeline

**Status:** accepted, 2026-12-04.

Two forces pull against each other. The Bot runs for an hour or two in a container whose host can restart without warning, so audio left on its disk is audio lost. And speech-to-text numbers speakers afresh in every request: transcribing each piece of audio on its own gives "speaker 1" a different voice in each piece.

The Bot uploads the Recording to R2 in Audio Chunks of about 30 seconds, each as soon as it is complete, so a lost container costs at most one chunk. A rejoin in the same Bot Session keeps adding chunks to the same Recording. Transcription starts after the Bot Session stops recording. It joins all of the Recording's chunks into one audio and sends that to speech-to-text in one request, so Speaker labels hold across the whole meeting. Speaker naming then matches each label to the names in the Speaker Timeline by when each voice spoke. A model that gives no Speaker labels gets its speakers from the Speaker Timeline alone.

## Consequences

- There is no live transcript. A Transcript exists only after the meeting, and transcription time grows with meeting length.
- Each chunk carries its start time, so a gap from a rejoin stays a gap and Segment times match the Speaker Timeline.
- A meeting longer than a speech-to-text provider accepts in one request needs a different answer, and a new ADR.
- Speaker names are the names the Platform shows, so a Guest who renamed themselves appears under the name they chose.

## Considered options

- Transcribe each chunk as it arrives: Speaker labels do not match across chunks.
- Upload one file at the end: a host restart loses the whole meeting.
- Separate audio per participant: Meet's page allows it, Teams' gives one mixed stream, so both would still need the Speaker Timeline.
