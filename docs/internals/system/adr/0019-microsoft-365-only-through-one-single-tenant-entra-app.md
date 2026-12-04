# Microsoft 365 is the only calendar and sign-in, through one single-tenant Entra app

**Status:** accepted, 2026-12-04.

The Organization's people, calendars and accounts all live in Microsoft 365. Google Meet meetings still reach those calendars: since September 2025 Google puts the Meet link in the location of invites it sends to Outlook. A second calendar source would double the sync, the subscriptions and the matching of people, for no Organization we serve.

v1 reads calendars only from Microsoft Graph. The deployer registers one single-tenant app in their own Entra tenant, and that tenant is the Organization; the app's id and the tenant's id are deployment configuration, not code. Sign-in is Microsoft only. It accepts a token only when its `tid` is the Organization's tenant and its `acct` is 0, because an Entra guest gets tokens with our `tid` too and `acct = 1` is the only claim that tells them apart. A User is keyed by the token's `oid`.

## Consequences

- An organization on Google Workspace cannot use v1. Adding Google Calendar means a second calendar source behind Calendar's port, and a new ADR.
- Email and password and the GitHub and Google social sign-ins leave Identity when Microsoft sign-in arrives. That change narrows and replaces the auth providers, so it needs the owner's sign-off under `AGENTS.md`.
- Every table holds one Organization's data. Serving a second organization from one deployment would need a multi-tenant app and an Organization id on every row.
- The tenant id in an Admin Consent callback is not proof of anything; the configured tenant is.

## Considered options

- A multi-tenant Entra app: publisher verification and every customer's consent, for a product that serves one organization per deployment.
- Accept Entra guests: people visiting the tenant would read Transcripts of meetings they were invited to as outsiders.
- Google Calendar beside Microsoft 365: twice the sync for meetings that already appear in Outlook.
