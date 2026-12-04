# Identity

Who is calling. Identity owns the people who can sign in, how they prove who they are, and how long that proof lasts. Other contexts reference a User by id and learn the caller from Identity's middleware.

## Language

**User**:
A person who can sign in. Every other context refers to a User by id only. A User who belongs to the Organization is a Member, a term [Organization](../organization/GLOSSARY.md) owns.
_Avoid_: Account, customer, profile

**Sign-in**:
Proving to the system that you are a User, which starts a Session. The only way is a Microsoft account of the Organization's tenant that is not an Entra guest; Identity checks the token's tenant and guest claims every time (Identity ADR 0003).
_Avoid_: Login, log in, authenticate (as a noun), Microsoft login, SSO

**Sign-in refusal**:
A Sign-in Identity turns down: the account belongs to another tenant, it is an Entra guest, or the token lacks the claims the check needs. The sign-in page says which.
_Avoid_: Login error, auth failure, rejection

**Dev sign-in**:
Signing in by email alone, with no password and no Microsoft account, on a local development stack. The api refuses to start with it anywhere else (Identity ADR 0004).
_Avoid_: Demo login, test login, backdoor

**Session**:
The period during which the system accepts a signed-in User's requests without asking again. It ends at sign-out or when it expires.
_Avoid_: Token, cookie, login

**Current User**:
The User a request acts for, known only after Identity has checked the Session. A request without one is refused before any other context sees it.
_Avoid_: Viewer, me, principal

**MCP client**:
An AI assistant or tool that calls the MCP endpoint for a User, such as Claude or Cursor. It registers itself with Identity, and acts only for a User who gave it Consent.
_Avoid_: Agent, integration, connected app, OAuth client (outside the auth package)

**Consent**:
A User's permission for one MCP client to act for them. The User gives it once on the consent screen, after Sign-in; the MCP client then holds an access token bound to the MCP endpoint.
_Avoid_: Authorization, grant, approval
