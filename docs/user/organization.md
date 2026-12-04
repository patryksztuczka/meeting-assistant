# Running your Organization

This page is for Admins. An Admin connects meeting-assistant to Microsoft 365, sets the rules every Notetaker follows and decides who else is an Admin. You do all of it by asking your AI assistant ([Connecting an AI assistant](ai-assistants.md)).

The first Admin is the person whose email the deployment names as the Bootstrap Admin. They become an Admin the first time they use a tool, so their first request can be the one below.

## Connect Microsoft 365

Notetakers find meetings in your colleagues' Outlook calendars. Before they can, a Microsoft global administrator of your tenant has to approve the connection once.

> Connect Microsoft 365.

Your assistant gets back a Microsoft link. Open it, or send it to a global administrator if you are not one. The link works once, for one hour.

After they approve, the browser lands on a page that says what happened:

- **Microsoft 365 is connected.** Your colleagues appear as Members within a few minutes, and their calendars are read soon after.
- **Microsoft 365 was not connected.** The administrator declined. Ask for a new link.
- **Microsoft 365 did not grant every permission.** The approval went through, but the app still cannot read calendars or the directory. Whoever registered the app in Microsoft Entra has to add the missing permissions. Then ask for a new link.
- **This link did not work.** It expired or was already used. Ask for a new link.

Asking for a link again once you are connected is safe. Your assistant tells you since when the Organization has been connected.

## See who is a Member

> List the Members.

Everyone in your Microsoft directory is a Member, except guests and disabled accounts. For each Member you see whether they are an Admin, which Bot Policy applies to them and whether their calendar is being read. When a calendar cannot be read, the list says why, for example "This person has no Exchange mailbox."

Someone who joins your Microsoft tenant shows up after the next Directory sync, which runs once a day and right after you connect.

## Change the Organization Policy

The Organization Policy holds the rules for every Meeting:

| Rule                    | Starts as           | What it decides                                                                 |
| ----------------------- | ------------------- | ------------------------------------------------------------------------------- |
| Default Bot Policy      | all                 | which Meetings get a Notetaker for Members who have not chosen                  |
| Notetaker name template | `{Owner} Notetaker` | the name the Notetaker joins with; it must contain `{Owner}`                    |
| Lobby timeout           | 30 minutes          | how long a Notetaker waits in the Lobby before it gives up                      |
| Leave rules             | 2 and 240 minutes   | how long it stays alone in a meeting, and the longest it records                |
| Retention period        | 90 days             | how long after a meeting ends its audio and Transcript are kept, from 1 to 3650 |

> What is our Organization Policy?
>
> Name Notetakers "{Owner}'s notes" and let them wait 15 minutes in the lobby.

Every Member can read the policy. Only an Admin can change it. A change reaches Meetings already planned within five minutes. A Notetaker already in a meeting keeps the rules it joined with.

### Retention period

Once a day, meeting-assistant deletes every meeting that ended longer ago than the Retention period, with its audio and its Transcript. Nobody can bring a deleted meeting back. Shortening the period deletes the older meetings at the next daily run, so check the number before you change it:

> Keep recordings and transcripts for 30 days.

A meeting whose Notetaker is still busy with it is never deleted. An Admin can also delete one meeting at once, whoever owns it ([Delete a meeting](meetings.md#delete-a-meeting)).

## Make someone an Admin

> Make Ben an Admin.
>
> Ben no longer needs to be an Admin.

Your assistant finds Ben's id in the list of Members. The Organization always keeps at least one Admin, so taking the role from the last one fails. Make someone else an Admin first.
