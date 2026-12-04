# When the Notetaker stops joining

The Bot drives the Teams and Google Meet web pages the way a person would: it finds buttons by selector and reads the page's text for phrases such as "Asking to be let in". When Microsoft or Google change their page, a selector or a phrase stops matching and the Notetaker stops joining, waits forever or leaves too early. This page is how to tell which one, reproduce it and fix it.

## Recognise it

Read the Meeting's State history: ask the assistant what happened to the meeting, or `GET /api/meetings/<id>`. Each pattern points at one part of the page code:

| What the history says                                                                                                                  | What probably broke                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| "The Notetaker could not join the meeting: ..." for every meeting on a Platform                                                        | a pre-join step: the browser launcher, the name field or the join button                              |
| "Nobody let the Notetaker in within 30 min." although people say they admitted it                                                      | the Bot does not see that it was let in: the Lobby phrases or the leave button                        |
| "Someone in the meeting refused to let the Notetaker in." although nobody did                                                          | the denied phrases match text the Platform shows for something else                                   |
| "The Notetaker left because the meeting ended." or "...everyone else had left." minutes after it was let in, with people still talking | the Leave rules read the page wrong: the "meeting ended" or "alone" phrases, or the participant count |
| a Transcript where every line has an unnamed Speaker                                                                                   | the speaking selectors behind the Speaker Timeline                                                    |

After "could not join the meeting:" the history quotes the first 300 characters of the text the Bot saw on the page. That text often says what happened outright. A made-up Google Meet link, for example, gives "The Notetaker could not join the meeting: You can't join this video call Return to home screen ...".

## Read the Bot's logs

The Bot writes one JSON line per event to standard output, each annotated with the `attempt` and the `platform` (`teams`, `meet` or `fake`). The lines that matter:

| Message                                | Means                                                                                                          |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `In the Lobby` with `guessed`          | it is waiting to be admitted; `guessed: true` means no Lobby phrase matched and it assumed so after 10 seconds |
| `Recording`                            | it saw that it was let in and started recording                                                                |
| `Leaving` with `reason`                | why it left: `alone`, `meeting_ended`, `record_until`, `stop_signal` or `removed`                              |
| `Bot failed` with `reason`             | why it gave up, see below                                                                                      |
| `Not admitted` with `reason`           | `denied`, `no_one_responded` (Google Meet stopped asking) or `lobby_timeout`                                   |
| `Click failed`, `Chat input not found` | a selector found nothing clickable; the Bot goes on                                                            |

The `reason` of `Bot failed`:

| `reason`                | The Bot                                                                         |
| ----------------------- | ------------------------------------------------------------------------------- |
| `sign_in_wall`          | was sent to a Microsoft or Google sign-in page                                  |
| `prejoin_timeout`       | did not reach the pre-join screen within 60 seconds on Teams, 45 on Google Meet |
| `no_name_field`         | Google Meet only: saw the join button but no field to type its name into        |
| `join_button_not_found` | found no join button within 20 seconds                                          |
| `join_button_disabled`  | found the join button, still disabled after 5 more seconds                      |
| `refused`               | read one of the Platform's "you cannot join" phrases                            |
| `redirected`            | Google Meet only: the page left `meet.google.com`                               |
| `page_error`            | a page action timed out after 30 seconds; the message names the action          |
| `browser_error`         | Chromium did not start                                                          |
| `audio_capture_error`   | ffmpeg stopped recording                                                        |

Where the lines are:

- **Locally**, each Bot runs in a Docker container whose name contains `BotSessionObject-`. `docker ps -a --filter name=BotSessionObject-` lists them, also after they exit, and `docker logs <name>` prints the lines.
- **On Cloudflare**, the Worker logs (`alchemy logs`, see [Deploy](deploy.md#logs)) carry the Bot Session's side: `Bot container ended with an error`, `Bot Session could not take the request`, `Bot sent a report kind this version does not know`. The container's own lines are in Cloudflare's logs for the Worker's containers. Nobody has looked at them on a deployed stage yet.

## Where the selectors live

All of it is in `apps/bot/src/`. The Bot always runs Chromium with `--lang=en-US`, so every phrase is the English text.

| File                                | Holds                                                                                                                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `platforms/microsoft-teams.page.ts` | the `TEAMS` lists: the "continue in this browser" launcher, the name field, camera, microphone and audio toggles, the join and leave buttons, chat, and the Lobby, denied, fatal, ended, removed and alone phrases |
| `platforms/google-meet.page.ts`     | the `MEET` lists, the same parts for Google Meet                                                                                                                                                                   |
| `platforms/meeting-page.ts`         | what both share: polling for a selector, reading the page's text, and the script that counts participants from the People button or the video tiles                                                                |
| `speaker-watch.ts`                  | the speaking selectors behind the Speaker Timeline, for both Platforms                                                                                                                                             |
| `bot.ts`                            | the order of the steps: prepare, ask to join, wait in the Lobby, record, watch, leave                                                                                                                              |

Each list is tried in order and the first match wins, so add the new selector in front and keep the old ones until the old page is gone. Several selectors and phrases come from Vexa and ScreenApp's meeting-bot at the commits `apps/bot/NOTICE` names. When a page changes, see whether those projects already follow it, and keep `NOTICE` true about what you took.

## Reproduce it against a live meeting

This needs a meeting you can admit the Notetaker to.

```sh
pnpm --filter @meeting-assistant/bot build && docker build --tag meeting-assistant-bot:dev apps/bot
node apps/bot/scripts/live-run.mjs '<meeting link>' --name 'Test Notetaker'
```

The script runs the image with a local receiver in place of the Durable Object, and prints each report as it arrives. Admit the Notetaker, talk, then press Ctrl-C or leave. Everything lands in `.scratch/bot-live/<start time>/`: `reports.jsonl`, the Audio Chunks and the speaker turns. [`apps/bot/README.md`](../../apps/bot/README.md) has the flags and the command that checks the audio is not silent.

To look at the page yourself, open the same link in Chrome with the language set to English, as a Guest, and use the developer tools to find what the selector should be now.

## Reproduce it with the fake meeting

`apps/bot/test/fake-meeting.html` is a small page shaped like Google Meet: a name field, "Ask to join", a Lobby, a call with tiles and a leave button. The `fake` platform drives it with the Google Meet code. It does not exercise any Teams selector.

- `node apps/bot/scripts/live-run.mjs --fake` runs the image against it.
- `pnpm test:integration` builds the image and runs it against the page in `apps/bot/src/bot.integration.test.ts`.
- [Local development](development.md#send-a-notetaker-to-the-fake-meeting) runs the whole loop through the api: Bot Session, Recording and Transcript.

When you change a Google Meet selector, change the fake page to match the new Google Meet, so the integration test covers the new selector and not the old one.

## Ship the fix

1. `pnpm test` and `pnpm test:integration` for the Bot.
2. One live run on the changed Platform with `live-run.mjs`, and a note of what you saw in the pull request.
3. `pnpm run deploy` builds the new image and publishes it with the Worker ([Deploy](deploy.md)).
