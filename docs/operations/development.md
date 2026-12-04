# Local development

You need Node 26.13.0 (`.node-version`), pnpm 11.28.9 and Docker.

## Start the stack

```sh
pnpm install     # also installs the Git hooks
pnpm dev         # Postgres in Docker, migrations, the Bot's build, the api Worker via alchemy dev, the web app via vp dev
pnpm dev:doctor  # in a second terminal: checks the stack and signs in the demo Member demo@example.com
```

`alchemy dev` builds the Bot's container image from `apps/bot/dist/`, so `pnpm dev` builds the Bot before it starts the api. Restart `pnpm dev` after a change in `apps/bot` or `packages/domain` to put it in the image. When the Bot does not build, `pnpm dev` stops and `.dev/logs/bot.log` says why.

`pnpm dev` prints the URLs. Open the web URL, choose **Sign in as the demo Member** and you land on the home page with the MCP address to give your assistant. The CLI's `db migrate` command applies `packages/database/migrations/` to the local database on every start.

Ports come from a hash of the checkout path, so two worktrees can run `pnpm dev` at once. Each checkout gets its own Compose project and database. [AGENTS.md](../../AGENTS.md#commands) lists where the state and logs live and the variables that override the ports.

`pnpm dev:status` shows what is running, `pnpm dev:stop` stops it, and `pnpm db:down` also stops this checkout's Postgres.

## Sign-in

Production signs in only with Microsoft. `pnpm dev` sets `DEV_SIGN_IN=true`, which adds `POST /api/auth/dev/sign-in` and the **Sign in as the demo Member** button: it signs in any email with no password, creating the User on first use. The api refuses to start with it unless `APP_ENV` is `development` and `AUTH_BASE_URL` is a localhost origin (Identity ADR 0004).

```sh
curl -si -X POST "<web URL>/api/auth/dev/sign-in" -H 'content-type: application/json' \
  -d '{"email":"ana@example.com","name":"Ana"}'   # Set-Cookie holds the Session
```

To try Microsoft sign-in itself, register an app in a test tenant and put its values in `.env.local` ([Entra app](entra-app.md)).

## Make the demo user a Member

Signing in makes a User, not a Member. Without Microsoft 365, no Directory sync runs, so nobody is a Member, and sending a Notetaker, choosing a Bot Policy or reading the Organization Policy answers 403 `NotAMemberError`. Name the demo user as the Bootstrap Admin in `.env.local`:

```sh
BOOTSTRAP_ADMIN_EMAIL=demo@example.com
```

Restart `pnpm dev`. The demo user's next request that needs a Member makes them a Member and an Admin, and the api logs `Bootstrap Admin recognised` (Organization ADR 0001). This only works while the database has no Admin. Once another email became the Admin there, changing the variable does nothing, and the role stays across restarts because `pnpm db:down` keeps the database's volume. Other emails you sign in with through the Dev sign-in stay Users who are not Members.

```sh
curl -si -X POST "<web URL>/api/auth/dev/sign-in" -H 'content-type: application/json' \
  -d '{"email":"demo@example.com","name":"Demo Member"}'    # copy the cookies from Set-Cookie
curl -si -X POST "<web URL>/api/meetings" -H 'content-type: application/json' -H 'cookie: <cookies>' \
  -d '{"meetingLink":"https://meet.google.com/abc-defg-hij"}'   # 201 with the Meeting
```

The Notetaker really starts: a Bot container opens the link. A made-up Google Meet link ends the Bot Session `failed` within seconds, with the page's "You can't join this video call" in its State history.

## Send a Notetaker to the fake meeting

`BOT_FAKE_MEETING_URL` sends every Bot to a test page instead of its Meeting Link, so the whole loop runs on your machine: Bot Session, Recording, the fake speech-to-text and a Transcript. The Bot runs in Docker, so serve the page where the container can reach it:

```sh
python3 -m http.server 8766 --directory apps/bot/test    # any static server and free port
```

and in `.env.local`, next to the Bootstrap Admin:

```sh
BOT_FAKE_MEETING_URL=http://host.docker.internal:8766/fake-meeting.html?end=40
```

Restart `pnpm dev` and send a Notetaker to any Teams or Google Meet link as the demo user. The page admits the Notetaker after 3 seconds and ends the meeting 40 seconds later (`?lobby=` and `?end=`, [`apps/bot/README.md`](../../apps/bot/README.md)), and the Meeting goes `starting`, `recording`, then `done` with "The Transcript is ready." `docker ps -a --filter name=BotSessionObject-` lists the Bot containers and `docker logs` shows what each did. With `?deny=3` instead, the page turns the Notetaker away from the Lobby and the Meeting ends `not_admitted` with "Someone in the meeting refused to let the Notetaker in." This was tried with Docker Desktop on macOS, where `host.docker.internal` reaches the host. Elsewhere, use an address of the host that containers can reach.

Remove the variable afterwards, or every Notetaker you send keeps going to the fake page.

## Environment

[`.env.schema`](../../.env.schema) declares every variable. Put local values in `.env.local`, which Git ignores, and run `pnpm env:check` to validate them.

The Microsoft keys (`MICROSOFT_TENANT_ID`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`) are optional locally. Without them **Sign in with Microsoft** fails, the Dev sign-in still works, and the api logs `Microsoft 365 is not configured; calendars and the directory stay unread`.

## Before you push

`pnpm check:changed` checks the files you touched. `pnpm verify` runs what CI runs, and the pre-push hook runs it too. Add `pnpm test:integration` when you touched SQL, migrations, auth or an endpoint.
