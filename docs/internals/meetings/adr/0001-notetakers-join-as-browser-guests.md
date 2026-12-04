# Notetakers join as browser guests, not as Microsoft Graph media bots

**Status:** accepted, 2026-12-04.

The Notetaker has to hear Microsoft Teams and Google Meet meetings, including ones organized outside the Organization. Microsoft's official way in, an application-hosted media bot on the Graph Communications API, needs Windows and the .NET media library, which a Linux container on Cloudflare cannot run, and it covers Teams only. Google Meet offers no API that hands a guest the meeting audio. Teams' own recordings and transcripts through Graph exist only for meetings organized in our tenant, and only when someone in the meeting starts them.

The Bot is a browser. Chromium driven by Playwright, with Xvfb, PulseAudio and ffmpeg, runs in a container, opens the Meeting Link, joins as a Guest under the name the Notetaker name template gives, waits in the Lobby and records the audio the page plays. It reads who is speaking from the page into the Speaker Timeline. Hosted notetakers and the open-source meeting bots join the same way.

## Consequences

- The Bot depends on each Platform's web page. A change to Teams' or Meet's markup breaks it, so the selectors need upkeep, and a broken join shows up as Bot Sessions that end `failed`.
- Joining depends on the organizer's settings. A tenant that blocks anonymous guests keeps the Notetaker out, and Teams' external bot detection holds it in the Lobby as a suspected threat by default. Not admitted is a normal ending, not an error.
- Teams accepts only some characters in a guest name, so the Notetaker name template must produce names that fit.
- Teams gives the page one mixed audio stream, so speakers come from the Speaker Timeline, not from separate streams (root ADR 0018).

## Considered options

- A Graph application-hosted media bot: Windows and .NET, Teams only.
- Teams cloud recordings and transcripts through Graph: only meetings our tenant organizes, only when someone starts recording, and nothing for Meet.
- A meeting-bot API such as Recall.ai: per-hour fees and a third party holding the recordings of an open-source product's users.
- Cloudflare Browser Rendering: it cannot capture media.
