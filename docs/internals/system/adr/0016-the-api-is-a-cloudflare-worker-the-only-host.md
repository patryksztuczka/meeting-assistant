# The api is a Cloudflare Worker, the only host

**Status:** accepted, 2026-12-04. Supersedes root ADR 0013.

Root ADR 0013 made a Node server in a container the default host, because a template cannot know where its users deploy. This project knows: it runs on Cloudflare. The roadmap needs Durable Objects for each meeting's bot, Containers for the browser bot, Queues for transcription, R2 for audio and Cron Triggers for calendar subscriptions. A second host would have to fake every one of them, and keeping the Node server alive for local work alone would mean the dev loop never runs the code that ships.

The api is one Cloudflare Worker, `apps/infra/src/worker.ts`, declared by the Alchemy stack in `apps/infra/alchemy.run.ts`. It serves `apps/api`'s `ApiHandler` for `/api/*` and `/.well-known/*`, and `apps/web/dist` as static assets for everything else, so the browser and the api share one origin. It reaches Postgres through Hyperdrive. `pnpm dev` runs the same Worker with `alchemy dev` on workerd, and `pnpm run deploy` deploys it with `alchemy deploy`. `apps/api/src/server.ts`, the Dockerfile and the Docker stack are gone.

## Consequences

- Code in `apps/api` and the packages it uses runs on workerd: web-standard APIs and `nodejs_compat` only, no long-lived process, no filesystem. Recurring work is a Cron Trigger, not a loop in a server.
- `apps/infra/src/worker.ts` composes the api with its database, better-auth and the sandbox. `apps/api` has no entry point of its own.
- better-auth's signing secret comes from `@alchemy.run/better-auth`, which generates it as a stack resource; `AUTH_SECRET` no longer exists.
- Code mode runs programs in a Dynamic Worker through the `CODE_SANDBOX` Worker Loader. The Node subprocess sandbox stays only for tests in `packages/capability` and `apps/api`.
- Alchemy keeps the stack's state on the Cloudflare account. `alchemy dev` keeps its own state under `apps/infra/.alchemy/`.
- Moving off Cloudflare means writing a new entry point for `ApiHandler` and replacing every Cloudflare resource the stack declares by then. Root ADR 0013 and the template's history show the Node server that did this once.

## Considered options

- Keep both hosts, as the template ships them: two entry points to keep working, and the container path would never run the Durable Objects, Queues and Containers the product is built on.
- Keep the container as the only host: the bot, the per-meeting state and the queues would need their own servers, brokers and storage, which is the operations work this project chose Cloudflare to avoid.
