# Meetings and Transcripts

Send a Notetaker to a Microsoft Teams or Google Meet meeting and get a Transcript of it afterwards. You do all of it by asking your AI assistant, once it is connected ([Connecting an AI assistant](ai-assistants.md)).

## Send a Notetaker

Paste the meeting's join link into your assistant and ask it to send a Notetaker:

> Send a Notetaker to https://teams.microsoft.com/meet/1234567890?p=abc

The Notetaker joins as a guest named after you, for example "Alice Smith Notetaker", and waits in the lobby. Someone in the meeting has to let it in. Once it is in, it records until everyone else has left, the meeting ends, or it has recorded for 4 hours.

Sending the same link again while the Notetaker is still there does nothing new. Your assistant gets back the meeting it already sent to.

## Check on a meeting

Ask what happened:

> Did the Notetaker get into my 10:00 meeting?
>
> What meetings did I record this week?

Each meeting keeps a history of what the Notetaker did, in sentences your assistant can pass on, such as "Nobody let the Notetaker in within 30 min." When a meeting has no Transcript, that history says why.

## Cancel a Notetaker

> Cancel the Notetaker in my current meeting.

The Notetaker leaves, nothing is transcribed and the audio recorded so far is deleted. This cannot be undone. Once the meeting has ended and the Transcript is being made, it is too late to cancel.

## Get a Transcript

The Notetaker starts on the Transcript as soon as it leaves the meeting. Ask for it in the format you need:

> Summarise yesterday's planning meeting.
>
> Save the transcript of my last meeting as `daily.md`.
>
> Give me the transcript of the 10:00 call as WebVTT subtitles.

A Transcript comes as Markdown with speaker names and times, as WebVTT, or as JSON with every line, its speaker and its start and end.

A Transcript of more than about an hour of talk is too long to hand to your assistant in one piece. It gets a download link instead, and an assistant that can run commands downloads the file from it. You can also ask for a link for a short Transcript, which is the quickest way to save one as a file.

## Good to know

- You see only the meetings you sent a Notetaker to. Nobody else can read your Transcripts yet.
- A download link works for 15 minutes, and anyone who has it can download that Transcript without signing in. Do not paste it anywhere public. Ask again for a new link when it has expired.
- If you ask for a Transcript while the Notetaker is still recording, your assistant hears that it is not ready yet and can try again later.
