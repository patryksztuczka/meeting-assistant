# Context map

## Contexts

- [Identity](./docs/internals/identity/GLOSSARY.md): owns every User, how they sign in and their Sessions. Sign-in runs on better-auth (Identity ADR 0001) and accepts only the Organization's Microsoft accounts (root ADR 0019).
- [Organization](./docs/internals/organization/GLOSSARY.md): owns the Organization, its Connection to Microsoft 365, its Members and Admins, and the Organization Policy.
- [Calendar](./docs/internals/calendar/GLOSSARY.md): owns each Member's Calendar Events, copied from Microsoft Graph, and the Graph Subscriptions and Reconciliation that keep them current. Microsoft 365 is the only calendar source in v1 (root ADR 0019).
- [Meetings](./docs/internals/meetings/GLOSSARY.md): owns the Meetings a Notetaker attends, their Owners, Bot Policies and Skips, the Bot Sessions that attend them, the Recording and Speaker Timeline each Bot Session produces, and who has Access to each Meeting.
- [Transcripts](./docs/internals/transcripts/GLOSSARY.md): owns each Meeting's Transcript and its Segments and Speakers, Search, and Delete when the Retention period ends.
- [Todos](./docs/internals/todos/GLOSSARY.md): owns the Todos a User keeps, their titles and whether each is done. The template's example context. It stays until the Meetings context replaces it, because MCP serves only Todos today.

## Relationships

An arrow points from the context that provides to the one that uses it. Nothing points back, so the product's contexts form one chain: Identity → Organization → Calendar → Meetings → Transcripts. A context calls the services of the ones before it, references their records by id, and never reads their tables.

- **Identity → every other context**: each request's caller is the Current User from Identity's authentication middleware. A request without a valid Session is refused before any other context sees it.
- **Identity → Organization**: every Member is a User, referenced by id. Identity checks a Microsoft token's tenant and guest claims against the deployment's configuration (root ADR 0019), so sign-in reads nothing of Organization's.
- **Organization → Calendar**: Calendar reads a Member's calendar only once the Organization has its Connection, and keeps one Graph Subscription per Member, referenced by id.
- **Organization → Meetings**: an Owner is a Member, and Access and Shares are for current Members only. Meetings reads the Default Bot Policy, the Notetaker name template, the Lobby timeout and the Leave rules from the Organization Policy through Organization's service.
- **Organization → Transcripts**: Transcripts reads the Retention period from the Organization Policy.
- **Calendar → Meetings**: Calendar emits a change for each Calendar Event it stores, updates or loses, as a Sync job naming the iCalUIds that changed (Calendar ADR 0001); Meetings consumes it and reads the event through Calendar's service. The Pre-join check fetches the Calendar Event by id through the same service (root ADR 0020). Calendar knows nothing about Meetings, Notetakers or Bot Policies.
- **Meetings → Transcripts**: Meetings emits a Bot Session that stopped recording; Transcripts consumes it, reads the Bot Session's state, the Recording and the Speaker Timeline by Bot Session id through Meetings' service, and reports the outcome there, so the Bot Session ends `done` or `failed`. A Transcript references its Meeting and Bot Session by id. Reading a Transcript and Search ask Meetings who has Access. Delete asks Meetings which Meetings may go, removes the Recording and finally the Meeting through Meetings, and deletes its own Transcripts in between (Transcripts ADR 0001). Meetings never calls Transcripts.
- **Identity → Todos**: every Todo belongs to one User, referenced by id only. Todos learns who is calling from the Current User; Todos never reads Identity's tables.
- **Todos → Identity**: none. Identity knows nothing about Todos, so removing the Todos context leaves sign-in working.

## Where each context's documents live

Each context keeps its glossary, its ADRs and any module files in its own folder under [docs/internals](./docs/internals). Decisions that belong to no single context live in [docs/internals/system/adr](./docs/internals/system/adr).

| Context            | Docs                                                         | Code                                                                                                                                                                          | ADRs cited as    |
| ------------------ | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Identity           | [docs/internals/identity](./docs/internals/identity)         | `packages/auth`, `packages/domain/src/identity`, `packages/client-runtime/src/identity`                                                                                       | Identity ADR     |
| Organization       | [docs/internals/organization](./docs/internals/organization) | `packages/core/src/organization`, `packages/domain/src/organization`, `packages/microsoft-graph`                                                                              | Organization ADR |
| Calendar           | [docs/internals/calendar](./docs/internals/calendar)         | `packages/core/src/calendar`, `packages/domain/src/calendar`, `packages/microsoft-graph`                                                                                      | Calendar ADR     |
| Meetings           | [docs/internals/meetings](./docs/internals/meetings)         | `packages/core/src/meetings`, `packages/domain/src/meetings`                                                                                                                  | Meetings ADR     |
| Transcripts        | [docs/internals/transcripts](./docs/internals/transcripts)   | `packages/core/src/transcripts`, `packages/domain/src/transcripts`                                                                                                            | Transcripts ADR  |
| Todos              | [docs/internals/todos](./docs/internals/todos)               | `packages/core/src/todos`, `packages/domain/src/todos`, `apps/api/src/capabilities/todos.capabilities.ts`, `packages/client-runtime/src/todos`, `apps/web/src/features/todos` | Todos ADR        |
| none (system-wide) | [docs/internals/system](./docs/internals/system)             |                                                                                                                                                                               | root ADR         |

Identity has no folder in `packages/core` yet: better-auth holds its rules, and the adapter in `packages/auth` maps them to the contract. It gets one when Identity grows rules of its own.

`packages/microsoft-graph` is the one adapter package for Microsoft Entra and Graph. It implements Organization's directory and tenant ports and Calendar's source and subscription ports, which share one token, one HTTP client and one fake.
