# Bot

The Bot is the Node program that joins a Google Meet or Microsoft Teams meeting as a guest, records it and reports to its Bot Session's Durable Object. Meetings ADR 0005 describes the protocol. `vp build` bundles `src/main.ts` into `dist/main.mjs`, and `Dockerfile` turns `dist/` into the image.

## Build the image

```sh
pnpm --filter @meeting-assistant/bot build && docker build --tag meeting-assistant-bot:dev apps/bot
```

Docker on an Apple Silicon Mac builds `linux/arm64`. Cloudflare runs `linux/amd64`; add `--platform linux/amd64` to build that one.

## Run it against a real meeting

From the repository root, with the link in single quotes:

```sh
node apps/bot/scripts/live-run.mjs 'https://meet.google.com/abc-defg-hij' --name 'Patryk Notetaker'
```

The script starts a local receiver that stands in for the Durable Object, then runs the image with the launch environment. Admit the Notetaker from the Lobby. Press Ctrl-C to send `SIGTERM`: the Bot leaves, uploads the last Audio Chunk, reports `Left` and exits. It also leaves on its own when it has been alone for `--alone-seconds` (120) or the meeting ends.

The receiver writes everything to `.scratch/bot-live/<start time>/`: `reports.jsonl`, `attempt-1/chunks/*.ogg` and `attempt-1/speakers/*.jsonl`. To check that the audio is not silent:

```sh
docker run --rm --entrypoint bash -v "$PWD/.scratch/bot-live:/in:ro" meeting-assistant-bot:dev -c 'for f in /in/*/attempt-1/chunks/*.ogg; do echo "$f $(ffmpeg -nostdin -i "$f" -af volumedetect -f null - 2>&1 | grep -o "mean_volume: .*")"; done'
```

`--fake` runs the same image against `test/fake-meeting.html` instead of a real link. The page reads three query parameters: `?lobby=<seconds>` is how long the Notetaker waits in the Lobby (3 by default), `?end=<seconds>` ends the meeting that many seconds after the Notetaker is let in, so the Bot leaves on its own without a `SIGTERM`, and `?deny=<seconds>` shows Google Meet's denial that many seconds into the Lobby instead of letting the Notetaker in. For a local end-to-end run through the api, add `?end=<seconds>` to `BOT_FAKE_MEETING_URL`.

## Tests

`pnpm test` runs the unit tests. `pnpm test:integration` builds the image and runs it against the fake meeting with a local receiver; it needs Docker.

`NOTICE` lists the selectors and setup steps taken from Vexa (Apache-2.0) and ScreenApp meeting-bot (MIT); their licenses are in `licenses/`.
