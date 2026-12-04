# Teams settings that let the Notetaker in

The Notetaker joins a Teams meeting the way a person without a Microsoft account does: it opens the Meeting Link in a browser, types its name and asks to join as a Guest (Meetings ADR 0001). Teams calls such a participant anonymous or unverified. Whether it gets in is decided by the Teams policies of the tenant that organizes the meeting, so for meetings your colleagues organize, it is your tenant's settings below. For a meeting another company organizes, theirs apply and you cannot change them.

You change these in the [Teams admin center](https://admin.teams.microsoft.com) or with the Teams PowerShell module. Meeting policy changes can take up to 24 hours to apply.

None of this has been tried against a live tenant yet. Issue #6 holds the live test; mark what you find there.

## Anonymous users can join

Two switches must both allow it:

- The organization-wide meeting setting **Anonymous users can join a meeting**: **Meetings** → **Meeting settings** → **Participants**. In PowerShell it is `Set-CsTeamsMeetingConfiguration -DisableAnonymousJoin $false`.
- The meeting policy of each organizer, **Anonymous users can join a meeting unverified**: **Meetings** → **Meeting policies** → the policy → **Meeting join & lobby**. In PowerShell, `Set-CsTeamsMeetingPolicy -Identity <policy> -AllowAnonymousUsersToJoinMeeting $true`.

Both allow it by default. Microsoft documents them in [Manage anonymous participant access to Teams meetings](https://learn.microsoft.com/en-us/microsoftteams/anonymous-users-in-meetings).

An organizer with Teams Premium can also turn on **Require unverified participants to verify their info before joining** in a meeting's **Meeting options**. That asks for a one-time code sent by email, and the Notetaker has no mailbox to receive it, so leave it off for meetings you want recorded.

When anonymous join is off, the Bot sees "Anonymous users can't join" on the page and the Bot Session ends `failed`, with "The Notetaker could not join the meeting:" and the page's text in its State history.

## Bot detection

Teams can detect bots that join meetings and treat them differently from people. The meeting policy setting is **Manage external bots and their access to meetings**, under **Meeting join & lobby** ([Manage external bots](https://learn.microsoft.com/en-us/microsoftteams/manage-external-bots)):

| Admin center                                                 | PowerShell `ExternalBotAccessMode` | What happens to the Notetaker if Teams detects it                                                       |
| ------------------------------------------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **When detected, require approval before joining** (default) | `RequireApprovalWhenDetected`      | it waits in the Lobby under **Suspected threats**, whatever the lobby settings, until someone admits it |
| **Block all detected bots**                                  | `BlockDetectedBots`                | it cannot be admitted at all                                                                            |
| **Do not detect bots**                                       | `AllowBots`                        | it is treated like any other anonymous participant                                                      |

Microsoft's page names `Set-CsTeamsMeetingPolicy` with `-ExternalBotAccessMode` for this, and `Get-CsTeamsMeetingPolicy -Identity <policy> | Select-Object Identity, ExternalBotAccessMode` shows the current value.

With the default, whoever admits the Notetaker should find it under **Suspected threats** or **Unverified** in the Lobby, with Teams' warnings. Tell your colleagues to expect that. With **Block all detected bots**, a detected Notetaker never gets in; nobody has checked yet how that looks from the Bot's side, so it may end `not_admitted` after the Lobby timeout or `failed` straight away.

Microsoft also runs a registration program for third-party meeting bots, which puts registered bots in the Lobby's **Waiting** section instead. meeting-assistant is not registered.

## The Lobby

The Notetaker always expects to wait in the Lobby and to be admitted by someone in the meeting. The meeting policy settings that decide who waits and who may admit are **Who can bypass the lobby** and **Who can admit from lobby** ([Manage lobby options](https://learn.microsoft.com/en-us/microsoftteams/who-can-bypass-meeting-lobby)). Anonymous participants wait in the Lobby under every **Who can bypass the lobby** value except **Everyone**, and organizers can change both in their **Meeting options**. You do not need to change either for the Notetaker.

The Notetaker waits for the Organization's Lobby timeout, 30 minutes unless an Admin changed it ([Running your Organization](../user/organization.md#change-the-organization-policy)). Nobody admitting it in that time ends the Bot Session `not_admitted`.

## The Notetaker's name

Teams reportedly refuses Guest names with characters other than letters, digits, spaces and `- ' . _ @` (research on issue #6). The api builds every Notetaker name to fit: it fills the Notetaker name template with the Owner's name, drops accents (`Łukasz` becomes `Lukasz`), turns any other character into a space and cuts the name to 64 characters (`packages/core/src/meetings/notetaker-name.ts`).

## Links the Notetaker accepts

Both Teams link forms work: the long `https://teams.microsoft.com/l/meetup-join/...` and the short `https://teams.microsoft.com/meet/<number>?p=...` (`packages/domain/src/meetings/meeting.ts`). Google Meet links are `https://meet.google.com/abc-defg-hij`, three, four and three lowercase letters. Any other link, including Zoom, is refused.

## To confirm on the test tenant

- [ ] The Notetaker gets into an internal meeting with the default settings, and where it shows in the Lobby.
- [ ] What the Bot Session says when **Block all detected bots** is on.
- [ ] A meeting organized in another company's tenant.
- [ ] The same from Cloudflare's IP addresses after the first deploy, not only from a home connection.
