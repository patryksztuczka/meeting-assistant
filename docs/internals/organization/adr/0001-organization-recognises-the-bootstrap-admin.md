# Organization recognises the Bootstrap Admin

**Status:** accepted, 2026-12-04.

A new deployment has no Admin, and only an Admin can create the Connection, so someone has to be the first. Sign-in would be the obvious place to grant it, but Identity comes before Organization in the context chain and may not call it, and the first Sign-in can happen before any Directory sync has made anyone a Member.

The deployment names one email as the Bootstrap Admin. Organization, not Identity, recognises it: when it checks whether a User is a Member or an Admin and no Admin exists yet, a User whose email matches, ignoring case, becomes a Member and an Admin on the spot. Directory sync applies the same rule. Seen from outside, the Bootstrap Admin becomes an Admin at their first Sign-in, because the first thing a User does is call a tool. Nobody else becomes an Admin on their own; an Admin makes another Member one.

## Consequences

- Changing the Bootstrap Admin's email after an Admin exists does nothing.
- If every Admin loses the role, the Bootstrap Admin gets it back at their next call while they are still a Member. Refusing to remove the last Admin keeps that from happening by accident.

## Considered options

- Grant the role at Sign-in in Identity: Identity would read Organization's tables, against the context map.
- An Admin set by a CLI command: one more step for the deployer, with the same result.
