# meeting-assistant

An open-source meeting notetaker for one organization. A bot joins the Microsoft Teams and Google Meet meetings in members' Microsoft 365 calendars, records the audio, and the transcripts are served through MCP. You ask your AI assistant for a transcript ("save today's daily as `daily.md`") instead of clicking through a web app. The web app only hosts the sign-in and consent screens. It runs on Cloudflare.

It is early. Today it has sign-in with Microsoft, the Microsoft 365 connection and calendar sync, Notetakers that record Teams and Google Meet meetings, Transcripts with Search, and the MCP server with OAuth and code mode that serves them. The plan is in the [roadmap, issue #1](https://github.com/patryksztuczka/meeting-assistant/issues/1).

## Stack

- One Cloudflare Worker serves the api (HttpApi and MCP) and the web app on one origin, and reaches Postgres through Hyperdrive.
- Effect 4.0.7 on every server surface, better-auth for sign-in, React 19 for the sign-in and consent screens.
- Alchemy 2 (beta) declares the infrastructure in `apps/infra/alchemy.run.ts`.
- Vite+ (`vp`), TypeScript 7 with Effect diagnostics, pnpm 11, Node 26.

[AGENTS.md](AGENTS.md) has the commands, where code goes and the rules. [docs/README.md](docs/README.md) indexes the rest.

## Quickstart

```sh
pnpm install
pnpm --filter @meeting-assistant/bot build   # alchemy dev builds the Bot's image from its dist
pnpm dev         # Postgres in Docker, the Worker via alchemy dev, the web app via vp dev
pnpm dev:doctor  # checks the stack and signs in the demo Member demo@example.com
```

[Local development](docs/operations/development.md) covers what to install first, ports, sign-in and environment variables.

## Deploy

```sh
pnpm run deploy      # builds, migrates, then alchemy deploy; plain `pnpm deploy` is a pnpm built-in
```

You need a Cloudflare account and a Postgres reachable from the internet, such as Neon. [Deploy](docs/operations/deploy.md) covers both.

Members sign in with Microsoft, so a deploy also needs an app registered in the Organization's Entra tenant ([Entra app](docs/operations/entra-app.md)). [Set up your Organization](docs/operations/setup.md) puts every step in order, from a fork to the first recorded meeting.

## Thanks

meeting-assistant started from [boberstack](https://github.com/patryksztuczka/boberstack), which borrows from:

- [rat-stack](https://github.com/joelhooks/rat-stack) by Joel Hooks. See [`UPSTREAM.md`](UPSTREAM.md).
- [pstack](https://github.com/cursor/plugins/tree/main/pstack) by Lauren Tan: the principle, playbook and review skills in `.agents/skills/`. See [`.agents/skills/UPSTREAM.md`](.agents/skills/UPSTREAM.md).
- [anti-slop](https://github.com/dmmulroy/anti-slop) by Dillon Mulroy: the `anti-slop` lint rules. See [`tools/oxlint/anti-slop/UPSTREAM.md`](tools/oxlint/anti-slop/UPSTREAM.md).

## License

[MIT](LICENSE). The meeting bot carries code and selectors adapted from projects under Apache-2.0 and MIT; their notices ship with it.

## Origin

This project started from the template at https://github.com/patryksztuczka/boberstack, commit [`08add6b27d9a781ebc3682551b179895464ca9bf`](https://github.com/patryksztuczka/boberstack/tree/08add6b27d9a781ebc3682551b179895464ca9bf), on 2026-12-04.

Setup cut the desktop app, the mobile app, the RPC transport, i18n, the welcome page and the beaver, and the container host; the Cloudflare Worker is the only host. It kept the todos example while MCP served nothing else, and cut it once the Meetings and Transcripts contexts had their own HttpApi and MCP tools. To cut a part later or bring one back, read its section in the template's [keep-or-cut skill](https://github.com/patryksztuczka/boberstack/blob/08add6b27d9a781ebc3682551b179895464ca9bf/.agents/skills/keep-or-cut/SKILL.md): it lists every file and line the part touches. To bring a part back, copy those from the template, then compare with the template's latest `master` for newer versions.
