# Dev sign-in, only on a local stack

**Status:** accepted, 2026-12-04.

Identity ADR 0003 leaves Microsoft as the only Sign-in, and Entra wants exact redirect URIs while `pnpm dev` picks ports per checkout. Without another way in, `pnpm dev:doctor`, the `verify-web` skill and every agent working in a worktree would need a real test tenant, a pinned port and a person at the Microsoft sign-in page.

`packages/auth` has a Dev sign-in: a better-auth plugin with one route, `POST /api/auth/dev/sign-in`, which takes an email and a name, creates the User on first use and starts a Session. It has no password, so anyone who can reach it is anyone they like. Three fences keep it local:

- It exists only when `DEV_SIGN_IN` is true. `pnpm dev` sets it; nothing else does, and `.env.schema` gives it no default.
- `AuthSettings.layerConfig` fails with a `ConfigError` when `DEV_SIGN_IN` is true and `APP_ENV` is not `development` (a missing `APP_ENV` counts as production), or `AUTH_BASE_URL` is not a `localhost`, `127.0.0.1` or `[::1]` origin. The api does not start, and on Cloudflare the config is read while Alchemy evaluates the Worker, so `pnpm run deploy` fails before anything is uploaded.
- `validateUserInfo` lets the `dev-sign-in` method create a User only while the plugin is installed.

The web app shows the "Sign in as the demo Member" button only in a Vite dev build (`import.meta.env.DEV`), so a production bundle never ships it. The button is a convenience; the fences are on the server.

## Consequences

- A User made by Dev sign-in has no Microsoft account. When the same email later signs in with Microsoft, it is refused with `account_not_linked`, because implicit account linking is off.
- The api integration tests drive the real better-auth with `devSignIn` on and off, against a stub Microsoft token endpoint.

## Considered options

- better-auth's `testUtils` plugin: it adds no route, so the browser, the doctor and an MCP client's `/sign-in` could not use it.
- Email and password in development only: a second sign-in method with its own pages and mail, never used in production.
- A fake Entra server: an OIDC issuer, keys and consent pages to build and keep in step with Microsoft, for what one route does.
