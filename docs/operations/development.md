# Local development

You need Node 26.13.0 (`.node-version`), pnpm 11.28.9 and Docker.

## Start the stack

```sh
pnpm install     # also installs the Git hooks
pnpm dev         # Postgres in Docker, migrations, the api Worker via alchemy dev, the web app via vp dev
pnpm dev:doctor  # in a second terminal: checks the stack and signs in the demo Member demo@example.com
```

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

## Environment

[`.env.schema`](../../.env.schema) declares every variable. Put local values in `.env.local`, which Git ignores, and run `pnpm env:check` to validate them.

The Microsoft keys (`MICROSOFT_TENANT_ID`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`) are optional locally. Without them **Sign in with Microsoft** fails and the Dev sign-in still works.

## Before you push

`pnpm check:changed` checks the files you touched. `pnpm verify` runs what CI runs, and the pre-push hook runs it too. Add `pnpm test:integration` when you touched SQL, migrations, auth or an endpoint.
