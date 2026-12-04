# Auth

## What exists

Sign-in with Microsoft only, through better-auth mounted at `/api/auth` in the api. The provider is configured for the deployment's Entra tenant, and `validateUserInfo` refuses another tenant (`wrong_tenant`), an Entra guest or a token without `acct` (`entra_guest`) on every Sign-in (Identity ADR 0003). A refusal returns to `/sign-in?error=<code>`, which explains it. Email and password routes answer `404`.

`pnpm dev` sets `DEV_SIGN_IN=true`, which adds `POST /api/auth/dev/sign-in` (email and name, no password) and a "Sign in as the demo Member" button in Vite dev builds (Identity ADR 0004). The `/sign-in` page, the `/oauth/consent` page for MCP clients, and a "Sign out" button in the header. The api reads the session in its HttpApi middleware and answers `401` without one.

Code: `apps/web/src/features/auth/`, `packages/auth/` (`microsoft-claims.ts` is the tenant and guest check, `dev-sign-in.ts` the Dev sign-in), tables created in `packages/database/migrations/0001_init.sql`.

## How to reach it

`/sign-in` while signed out. The demo Member is `demo@example.com`; the button and `pnpm dev:doctor` sign it in. For a second User, post another email to the Dev sign-in:

```sh
curl -si -X POST "$WEB/api/auth/dev/sign-in" -H 'content-type: application/json' \
  -d '{"email":"verify+2@example.com","name":"Second"}'
```

Microsoft sign-in itself needs a test tenant with a pinned `DEV_WEB_PORT` ([Entra app](../../../../docs/operations/entra-app.md)). Without `MICROSOFT_*` in `.env.local`, the Microsoft button answers with an error, which is expected.

## Drive

1. Open `/sign-in`. It offers "Sign in with Microsoft" and, under "local development", "Sign in as the demo Member". No email or password field, no GitHub or Google.
2. Open `/sign-in?error=wrong_tenant`, then `?error=entra_guest`. Each shows its sentence.
3. Open `/` signed out. It redirects to `/sign-in?redirectTo=%2F`. Choose "Sign in as the demo Member". You land on the home page, signed in, with the MCP address.
4. Sign out. You are on `/sign-in` and `/` redirects again.
5. `POST /api/auth/sign-in/email` and `/api/auth/sign-up/email` answer `404`.
6. With a test tenant only: sign in with Microsoft as a member, then as an account of another tenant and as a guest. Only the member gets in.

## What usually lies

- **"Invalid origin" or a rejected callback URL in dev.** `pnpm dev` sets `AUTH_BASE_URL` to the web URL, so redirects stay on the web origin, and `AUTH_TRUSTED_ORIGINS` to the api URL, because the Vite proxy rewrites `Origin` to it. If sign-in fails only in dev with `403`, one of the two drifted. Check `.dev/logs/api.log`.
- **The Dev sign-in hides the tenant check.** It never goes through Microsoft, so a broken `validateUserInfo` still lets the demo Member in. `apps/api/src/http/sign-in.integration.test.ts` drives the real callback with crafted ID tokens; run it when you touch `packages/auth`.
- **Stale data after sign-out.** The private routes keep their atoms in their own registry, which sign-out disposes when it leaves them (root ADR 0010). If something moves those atoms, such as the MCP client profile on the consent page, to the root registry, the next user briefly sees what the previous user loaded. Sign in as a second User after step 4 to catch it.
- **A session cookie from an earlier run.** A reused browser profile is already signed in, so `/sign-in` jumps straight to `/`. Start from a fresh profile or sign out first.
- **Unit tests of the page.** They never talk to better-auth, so a broken `/api/auth` route passes them.
