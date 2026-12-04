# Set up your Organization

The order of the steps from a fork of this repository to the first meeting a Notetaker records for your Organization. Each step links the page that has the detail. Do them in this order: the Entra app needs the deployment's origin, and Admin Consent needs both.

Nobody has gone through this end to end on a real tenant and Cloudflare account yet. The boxes at the end are what the first run has to confirm.

## What you need

- A Cloudflare account on the Workers Paid plan, which Containers need ([Containers pricing](https://developers.cloudflare.com/containers/pricing/)).
- A Postgres database that accepts connections from the internet, such as Neon, Supabase or RDS.
- A Microsoft 365 tenant, the Organization. Someone in it who may register apps (at least Application Developer), and someone who may grant Microsoft Graph application permissions (Privileged Role Administrator or Global Administrator) for Admin Consent. For a trial, use a test tenant of your own, not your company's.
- A machine with Node, pnpm and Docker ([Local development](development.md) has the versions). Docker builds the Bot's image, locally and on deploy.
- An AI assistant that can connect to a remote MCP server with OAuth, such as Claude or Cursor.

## 1. Run it locally

Fork and clone the repository, then follow [Local development](development.md): install, build the Bot, `pnpm dev`, `pnpm dev:doctor`. Set `BOOTSTRAP_ADMIN_EMAIL=demo@example.com` in `.env.local` and send a Notetaker to the fake meeting ([Send a Notetaker to the fake meeting](development.md#send-a-notetaker-to-the-fake-meeting)). When that Meeting reaches `done`, your machine can build and run everything the deployment runs.

## 2. Deploy once to learn the origin

Connect the Cloudflare account, pick a stage name and set the environment in `.env.production.local` ([Deploy](deploy.md)). Then `pnpm run deploy`. The output ends with the Worker's `url`, `https://<worker name>.<account subdomain>.workers.dev` unless you gave it a domain. That origin is `<origin>` from here on. Set `AUTH_BASE_URL` to it.

The Microsoft values are required from the first deploy, but you only get them in the next step. See the first box at the end.

## 3. Register the Entra app

In the Organization's tenant, register one single-tenant app with the redirect URIs `<origin>/api/auth/callback/microsoft` and `<origin>/api/organization/admin-consent`, the `acct` and `email` ID token claims, and the Graph permissions ([Register the Entra app](entra-app.md)). Do not grant admin consent in the admin center.

Put `MICROSOFT_TENANT_ID`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` and `BOOTSTRAP_ADMIN_EMAIL` in `.env.production.local`. The Bootstrap Admin is the person who connects Microsoft 365 in step 6, so use their work email in the tenant.

## 4. Deploy again

`pnpm run deploy`. Open `<origin>` and choose **Sign in with Microsoft** with the Bootstrap Admin's account ([Signing in](../user/sign-in.md)). Then try once with an account of another tenant: it must be refused.

## 5. Let the Notetaker into Teams meetings

Check the Teams policies the Notetaker depends on: anonymous join, bot detection and the Lobby ([Teams settings](teams-tenant.md)). With Microsoft's defaults, the Notetaker gets in once someone admits it from the Lobby, so there should be nothing to change. Tell your colleagues it shows up under **Suspected threats** or **Unverified** there.

## 6. Connect your assistant and Microsoft 365

As the Bootstrap Admin, add `<origin>/api/mcp` to your AI assistant and choose **Allow** ([Connecting an AI assistant](../user/ai-assistants.md)). Then ask it to "Connect Microsoft 365." and open the link it returns, or send it to whoever may grant Admin Consent ([Running your Organization](../user/organization.md#connect-microsoft-365)). The page Microsoft returns to says whether the Connection worked.

The first Directory sync runs right after. Ask "List the Members." Within a few minutes everyone in the tenant except guests and disabled accounts is there, and within the hour each calendar shows whether it is read and whether Change notifications are on ([Graph change notifications](graph-webhooks.md)).

## 7. Record the first meeting

Either send a Notetaker by link:

> Send a Notetaker to https://teams.microsoft.com/meet/1234567890?p=abc

or create a Teams meeting in Outlook at least ten minutes ahead and wait: the Notetaker joins one minute before the start ([Notetakers and Transcripts](../user/meetings.md)). Admit it from the Lobby, talk for a few minutes and leave. Then ask:

> What happened in my last meeting?
>
> Give me the transcript of my last meeting.

Until a speech-to-text provider is chosen (issue #7), the Transcript is scripted placeholder text over the real Recording ([Deploy](deploy.md#set-the-environment)). The Recording and the State history are real.

If the Notetaker does not get in, read its State history first ([When the Notetaker stops joining](notetaker-runbook.md)).

## What the first run has to confirm

- [ ] Whether the first deploy can run before the Entra app exists, with placeholder Microsoft values, or the app has to be registered against a guessed origin first.
- [ ] Sign-in: a Member gets in, another tenant and an Entra guest are refused, and the Bootstrap Admin becomes an Admin.
- [ ] Admin Consent from the assistant end to end, and how long until the token carries the roles.
- [ ] Directory sync lists the tenant's Members and leaves out guests, disabled accounts, shared and room mailboxes.
- [ ] Graph validates the webhook and a meeting moved in Outlook reaches its Meeting within a minute or two.
- [ ] The Notetaker, started from Cloudflare, gets into an internal Teams meeting, a meeting organized in another tenant and a Google Meet meeting.
- [ ] The Bot runs on Alchemy's default container size ([Deploy](deploy.md#what-the-stack-creates)).
