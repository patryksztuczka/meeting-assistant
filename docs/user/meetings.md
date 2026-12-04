# Meetings and Transcripts

Send a Notetaker to a Microsoft Teams or Google Meet meeting and get a Transcript of it afterwards. You do all of it by asking your AI assistant, once it is connected ([Connecting an AI assistant](ai-assistants.md)).

## Notetakers for your calendar

Once an Admin has connected Microsoft 365 ([Running your Organization](organization.md)), you do not have to send Notetakers yourself. Every meeting in your Outlook calendar with a Teams or Google Meet link gets one, unless your Bot Policy says otherwise.

A meeting gets one Notetaker however many of your colleagues are invited. It attends for the meeting's Owner and is named after them. The Owner is the organizer when they are a colleague. For a meeting someone outside sent, it is the first colleague who accepted the invitation, or the first who has not declined. Only the Owner's Bot Policy and Skip decide whether the Notetaker comes.

The Notetaker joins one minute before the start. Two minutes before, it checks the calendar again:

- If the meeting moved, it joins at the new time instead. The meeting's history says so, for example "Moved from 10:00 to 11:00; the Notetaker joins at 10:59."
- If the meeting was cancelled, no Notetaker comes.
- If the meeting link changed, it joins the new one.

Once the Notetaker is in the meeting, calendar changes no longer move it. Private meetings never get a Notetaker.

If nobody let the Notetaker in, or it failed to join, and the meeting then moves to a later time, a new Notetaker comes at the new time.

## What the Notetaker does in a meeting

The Notetaker joins as a guest, under its Owner's name: "Alice Smith Notetaker" unless an Admin changed the name template. Accents are dropped and symbols Teams does not allow become spaces, so "Łucja Nowak-Kowalska (PM)" joins as "Lucja Nowak-Kowalska PM Notetaker". Its camera and microphone are off, and it never speaks.

1. **It waits in the lobby.** Someone in the meeting has to let it in. In Teams it may be listed under **Suspected threats** or **Unverified**, because Teams marks it as a bot or as someone not signed in. It waits up to 30 minutes, the Organization's Lobby timeout.
2. **It says why it is there.** Once let in, it writes "Recording a transcript for Alice Smith" in the meeting chat.
3. **It records** the meeting's audio and notes who is speaking, from the names the meeting shows.
4. **It leaves** when everyone else has been gone for 2 minutes, when the meeting ends, after 4 hours of recording, or when someone removes it. Then it starts on the Transcript.

If its connection drops, it rejoins on its own and may wait in the lobby again. An Admin can change the name template, the Lobby timeout and the times above for everyone ([Running your Organization](organization.md#change-the-organization-policy)).

If nobody lets it in within the Lobby timeout, it leaves and the meeting has no Transcript. Its history then says "Nobody let the Notetaker in within 30 min." If someone in the meeting refuses it, it leaves at once and the history says "Someone in the meeting refused to let the Notetaker in." If you still want the meeting recorded, send a Notetaker again by link while the meeting is on.

## Choose which meetings get a Notetaker

Your Bot Policy decides which of the meetings you own get a Notetaker:

- **all**: every meeting you own.
- **organized by me**: only meetings you organized yourself.
- **none**: no meeting. You can still send one by link.

Until you choose, the Organization's Default Bot Policy applies.

> Only send Notetakers to meetings I organize.
>
> Never send a Notetaker to my meetings.
>
> Go back to the Organization's default for Notetakers.

**none** is how you stop the Notetaker for good. It covers every meeting you own, including invitations from outside the Organization that made you the Owner, until you choose again. It does nothing for meetings someone else owns: the Notetaker there follows their Bot Policy.

Your meetings in the next 14 days follow the new choice before your assistant answers.

## Skip a meeting

> Skip the Notetaker for tomorrow's 1:1 with Ana.

The meeting gets no Notetaker, and your Bot Policy stays as it is. Only the Owner can skip a meeting. A meeting you sent a Notetaker to by link, or one the Notetaker has already joined, cannot be skipped. Cancel the Notetaker instead.

## Send a Notetaker

Paste the meeting's join link into your assistant and ask it to send a Notetaker:

> Send a Notetaker to https://teams.microsoft.com/meet/1234567890?p=abc

The Notetaker joins at once, named after you, and waits in the lobby for someone to let it in ([What the Notetaker does in a meeting](#what-the-notetaker-does-in-a-meeting)).

Sending the same link again while the Notetaker is still there does nothing new. Your assistant gets back the meeting it already sent to.

Only Members of the Organization can send a Notetaker. If you joined recently, you become a Member after the next directory sync.

## Check on a meeting

Ask what happened:

> Did the Notetaker get into my 10:00 meeting?
>
> What meetings did I record this week?

Each meeting keeps a history of what the Notetaker did, in sentences your assistant can pass on, such as "Nobody let the Notetaker in within 30 min." When a meeting has no Transcript, that history says why.

## Cancel a Notetaker

> Cancel the Notetaker in my current meeting.

Only the meeting's Owner can cancel its Notetaker. The Notetaker leaves, nothing is transcribed and the audio recorded so far is deleted. This cannot be undone. Once the meeting has ended and the Transcript is being made, it is too late to cancel.

## Get a Transcript

The Notetaker starts on the Transcript as soon as it leaves the meeting. Ask for it in the format you need:

> Summarise yesterday's planning meeting.
>
> Save the transcript of my last meeting as `daily.md`.
>
> Give me the transcript of the 10:00 call as WebVTT subtitles.

A Transcript comes as Markdown with speaker names and times, as WebVTT, or as JSON with every line, its speaker and its start and end.

A Transcript of more than about an hour of talk is too long to hand to your assistant in one piece. It gets a download link instead, and an assistant that can run commands downloads the file from it. You can also ask for a link for a short Transcript, which is the quickest way to save one as a file.

## Search your meetings

Ask what was said without naming the meeting:

> What did we agree with Acme about the contract last month?
>
> Find where Ana talked about the budget in November.
>
> Kiedy ostatnio rozmawialiśmy o wdrożeniu?

Your assistant searches the Transcripts of every meeting you can read and gets back each place the words were said: the meeting, who said it, when, and the sentence around it. It then reads the whole Transcript of the meetings that matter before it answers.

Capital letters and Polish letters do not matter: "zazolc" finds "Zażółć". Words must match whole, so "spotkanie" does not find "spotkania". Your assistant knows this and tries the other forms of a word. You can narrow a search to some dates or to one speaker. A search shows the newest places first, up to 50 at a time.

## Who can read a meeting

You can read a meeting and its Transcript when:

- you own it;
- you were invited to it and did not decline;
- its Owner shared it with you.

A meeting you sent a Notetaker to by link has no invitation behind it, so only you can read it until you share it. Asking your assistant for your meetings lists all of these, and a search looks through all of them and nothing else.

Admins see the same meetings as everyone else, no more. Once you leave the Organization you can no longer read any meeting, including your own.

## Share a meeting

> Share yesterday's planning meeting with ben@contoso.com.
>
> Stop sharing the 10:00 call with Ben.

Your colleague can then read the meeting and its Transcript. Name them by their work email address. You can share only with colleagues in your Organization, and only meetings you own. People you invited can read the meeting already, so you do not need to share it with them.

When you stop sharing a meeting, any download link your colleague already has stops working too. Someone you invited keeps reading the meeting unless they declined.

## Delete a meeting

> Delete the recording and transcript of yesterday's 1:1 with Ana.

This deletes the meeting's audio, its Transcript and everything else kept about it, for everyone who could read it. Nobody can find or read it afterwards, its download links stop working, and there is no undo. Your assistant should ask you to confirm first.

Only the meeting's Owner or an Admin can delete it. You cannot delete a meeting while its Notetaker is still on its way, in the meeting or making the Transcript. Cancel the Notetaker or wait until the Transcript is ready. You also cannot delete a calendar meeting before it has ended. Skip it if you do not want a Notetaker there.

## How long meetings are kept

meeting-assistant deletes a meeting with its audio and Transcript once the Organization's Retention period has passed since the meeting ended. That is 90 days unless an Admin changed it. For a meeting you sent a Notetaker to by link, the time counts from when the Notetaker left. Deleting runs once a day, so a meeting can stay up to a day longer. When an Admin shortens the Retention period, the next run deletes the older meetings.

## Good to know

- A download link works for 15 minutes, and anyone who has it can download that Transcript without signing in. Do not paste it anywhere public. Ask again for a new link when it has expired.
- If you ask for a Transcript while the Notetaker is still recording, your assistant hears that it is not ready yet and can try again later.
