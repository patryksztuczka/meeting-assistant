# Deploy

The api and the built web app run as one Cloudflare Worker, `apps/infra/src/worker.ts` (root ADR 0016). It serves `/api/*` and `/.well-known/*` itself and `apps/web/dist` as static assets, and reaches Postgres through Hyperdrive. The Alchemy stack in `apps/infra/alchemy.run.ts` declares the Worker, its Hyperdrive connection and the Worker Loader that code mode runs programs in. The database is any Postgres on the internet, such as Neon, Supabase or RDS. The stack does not create it.

## Connect the Cloudflare account

Once per machine, add the provider to an Alchemy profile:

```sh
pnpm --filter @meeting-assistant/infra exec alchemy profile edit --add Cloudflare
```

In CI, set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` instead. Alchemy keeps the stack's state on the Cloudflare account, so a deploy from your laptop and one from CI see the same resources.

## Point it at a database

Create a Postgres database and put its connection string in `.env.production.local`, which is gitignored:

```sh
DATABASE_URL=postgres://user:password@host:5432/app
```

Hyperdrive connects to that URL from Cloudflare's network, so the database must accept connections from the internet. In CI, set `DATABASE_URL` as a secret instead. `pnpm env:check` with `APP_ENV=production` fails while it is missing.

Set `AUTH_BASE_URL` to the Worker's public origin, so better-auth builds links and the MCP resource URL from it.

## Deploy

```sh
pnpm run deploy      # plain `pnpm deploy` is a pnpm built-in
```

The deploy builds every package, applies `packages/database/migrations/` to `DATABASE_URL` with `cli db migrate` (root ADR 0011), then runs `alchemy deploy` on `apps/infra/alchemy.run.ts`. `@alchemy.run/better-auth` generates better-auth's signing secret as a stack resource. No secret goes in a committed file.

`pnpm --filter @meeting-assistant/infra run destroy` removes the Worker and its bindings.

## Run it locally

`pnpm dev` runs the same Worker with `alchemy dev` on workerd, next to the web app's Vite server ([development](development.md)). `alchemy dev` keeps its state in `apps/infra/.alchemy/`, which Git ignores.

## Before a deploy

A deploy to a shared stage, `alchemy destroy`, and a deploy whose plan replaces or deletes a resource need the owner's approval before you run them ([AGENTS.md](../../AGENTS.md#ask-first)).

## Mail transport

Sign-up sends a confirmation link, so a deployed api needs a way to send mail. Only Mailpit exists today, and without a real transport the api refuses to start. Cloudflare Email Service is the natural candidate on this host. Root ADR 0006 describes how to add a transport and set `MAIL_TRANSPORT`.
