# Sign in only with Microsoft, and check its claims on every Sign-in

**Status:** accepted, 2026-12-04.

Root ADR 0019 makes Microsoft Entra the only sign-in and accepts a token only from the Organization's tenant and only from a member of it. better-auth's `microsoft` provider keys the account on `oid` but does not check `tid` or `acct` in the redirect flow, and its implicit account linking would attach a Microsoft account to any existing User with the same email.

Identity keeps one social provider, Microsoft, configured for the deployment's tenant. Email and password, Sign-up, Verification links, Password reset and the GitHub and Google providers go. A pure function checks the raw ID token claims in better-auth's `validateUserInfo` hook, which runs when a User is created, when an account is linked and on every Sign-in, new or returning: the provider must be Microsoft, `tid` and `iss` must name the configured tenant, `acct` must be 0, and `oid` must be present. A missing `acct` counts as a guest, so the check fails closed when the app registration does not send the claim. Implicit account linking is off; a User is found by the account key `(microsoft, oid)`, never by email.

Directory sync creates the User of a Member who has never signed in, through the same account key, so their first Sign-in finds that User.

## Consequences

- Someone who becomes an Entra guest, or moves to another tenant, is refused at their next Sign-in, not only at their first.
- Microsoft sign-in in local development needs a real test tenant and fixed redirect URIs. Everyday local work uses the Dev sign-in instead (Identity ADR 0004).
- Removing the other providers narrows the auth providers, which needs the owner's sign-off under `AGENTS.md`.

## Considered options

- Check the claims once, when the User is created: a returning guest would keep signing in.
- Keep email and password for local development: two sign-in paths to test, and one of them never used in production.
