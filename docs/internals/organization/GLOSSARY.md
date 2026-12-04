# Organization

The company a deployment serves and the rules it sets for everyone in it. Organization owns who belongs, who may change the rules, the deployment's standing permission to read Microsoft 365, and the Organization Policy the other contexts read.

## Language

### The organization

**Organization**:
The one company a deployment serves. It is exactly one Microsoft Entra tenant, the one the deployer registered the app in (root ADR 0019).
_Avoid_: Tenant (outside code that talks to Microsoft), workspace, company, team, account

**Connection**:
The Organization's standing permission from Microsoft to read its directory and every Member's calendar. It exists once Admin Consent is given, and no calendar is read before that.
_Avoid_: Integration, installation, link, onboarding

**Admin Consent**:
Microsoft's approval, given once by a Microsoft administrator of the tenant, that lets the app read the directory and every calendar without asking each Member. It is not the Consent a User gives an MCP client, which Identity owns.
_Avoid_: Consent (alone), grant, permission

### People

**Member**:
A User who belongs to the Organization: a person Directory sync found in the Microsoft tenant as a full member of it. A Member's calendar is read and their Notetaker joins meetings whether or not they have ever signed in.
_Avoid_: User (when belonging to the Organization matters), employee, person, participant, account

**Entra guest**:
A person from another company who was invited into the Microsoft tenant. Microsoft issues their tokens for our tenant, but an Entra guest is never a Member and cannot sign in (root ADR 0019).
_Avoid_: Guest (alone: in Meetings a guest is how the Notetaker joins a meeting), external user

**Directory sync**:
Reading the Organization's people from Microsoft Entra: a person added to the tenant becomes a Member, and one who left stops being a Member. The first one runs right after Admin Consent.
_Avoid_: Import, member sync, provisioning

**Admin**:
A Member who may change the Organization: create the Connection, set the Organization Policy and make another Member an Admin or take the role away. It has nothing to do with Microsoft's administrator roles.
_Avoid_: Administrator, owner, superuser, manager

**Bootstrap Admin**:
The first Admin: the Member whose email the deployment names at setup, who becomes an Admin at their first Sign-in (Organization ADR 0001). Nobody else becomes an Admin on their own.
_Avoid_: Root, super admin, first user

### Policy

**Organization Policy**:
The rules the Admins set for every Meeting in the Organization: the Default Bot Policy, the Notetaker name template, the Lobby timeout, the Leave rules and the Retention period.
_Avoid_: Settings, config, org settings, preferences

**Default Bot Policy**:
The Bot Policy a Member follows until they choose their own. See [Meetings](../meetings/GLOSSARY.md) for Bot Policy.
_Avoid_: Auto-join mode, auto-join, default mode

**Notetaker name template**:
The pattern that makes a Notetaker's name from its Owner's name, such as "{Owner} Notetaker".
_Avoid_: Bot name, bot name template, display name

**Lobby timeout**:
The longest a Notetaker waits in the Lobby to be admitted before its Bot Session ends as not admitted.
_Avoid_: Admission timeout, wait limit

**Leave rules**:
When a recording Notetaker leaves a meeting on its own: it has been alone too long, the meeting has ended, or it reached the longest a Bot Session may record.
_Avoid_: Exit rules, auto-leave, stop conditions

**Retention period**:
How long after a Meeting ends its Recording and Transcript are kept before Transcripts deletes them, 90 days unless an Admin sets it. An Ad-hoc Meeting ends when its last Bot Session does.
_Avoid_: TTL, expiry, retention days, lifetime

### Borrowed terms

**User**:
Owned by Identity. For Organization, every Member is a User, referenced by id. See [Identity](../identity/GLOSSARY.md).
