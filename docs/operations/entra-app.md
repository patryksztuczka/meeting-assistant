# Register the Entra app

Members sign in with Microsoft, and the api reads the directory and calendars, through one single-tenant app registered in the Organization's Microsoft Entra tenant (root ADR 0019). Register one app per environment: one in a test tenant for local work, one in the Organization's tenant for production.

Local work does not need it: `pnpm dev` turns on the Dev sign-in (Identity ADR 0004). You need the app to try Microsoft sign-in itself, Admin Consent or calendar sync.

## What you need

- A Microsoft Entra tenant where you can register apps. For tests, use a tenant of your own, such as one from the Microsoft 365 Developer Program, never the Organization's.
- The origin the app runs on, called `<origin>` below. In production it is `AUTH_BASE_URL`. Locally it is the web URL of `pnpm dev`, which changes per checkout, so pin the port first:

```sh
export DEV_WEB_PORT=20300   # pnpm dev reads ports from the shell, not from .env.local
pnpm dev                    # the web URL is now http://localhost:20300
```

Entra compares redirect URIs exactly, so `<origin>` must match to the port.

## Register it in the Entra admin center

Microsoft's own walkthrough is [Register an app in Microsoft Entra ID](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app). You need at least the Application Developer role.

1. In the [Microsoft Entra admin center](https://entra.microsoft.com), open **Entra ID** → **App registrations** → **New registration**.
2. Name it, for example `meeting-assistant (dev)`.
3. Under **Supported account types**, choose **Single tenant only** (accounts in this organizational directory only).
4. Under **Redirect URI**, choose the **Web** platform and enter `<origin>/api/auth/callback/microsoft`. Register.
5. On the app's **Overview**, copy the **Application (client) ID** and the **Directory (tenant) ID**.
6. **Authentication** → **Web** → **Add URI**: `<origin>/api/organization/admin-consent`. Save. Leave the implicit grant boxes empty.
7. **Certificates & secrets** → **Client secrets** → **New client secret**. Copy its **Value** now; the portal shows it once. Note when it expires.
8. **Token configuration** → **Add optional claim** → **ID** → tick `acct` and `email` → **Add**. If the portal offers to add the Microsoft Graph `email` permission, accept.
9. **API permissions** → **Add a permission** → **Microsoft Graph**:
   - **Delegated**: `openid`, `profile`, `email`, `offline_access` and `User.Read`.
   - **Application**: `Calendars.Read` and `User.Read.All`.

Do not grant admin consent for the application permissions here. An Admin asks their AI assistant to connect Microsoft 365, which returns an Admin Consent link and records the Connection when it is approved ([Running your Organization](../user/organization.md#connect-microsoft-365)). Consent granted in the admin center gives the app the permissions, but the api records no Connection, so it reads no calendar and runs no Directory sync.

Whoever approves the Admin Consent link needs a Microsoft Entra role that may grant Microsoft Graph application permissions: Privileged Role Administrator or Global Administrator. Cloud Application Administrator and Application Administrator cannot grant Graph application permissions ([Grant tenant-wide admin consent](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/grant-admin-consent)).

`Calendars.Read` as an application permission lets the app read every mailbox's calendar in the tenant, not only Members'. Whether an Exchange RBAC for Applications scope can narrow it, and whether Graph Subscriptions respect that scope, is still open (issue #11).

Without the `acct` claim every account looks like an Entra guest and every Sign-in is refused with `entra_guest`: the check fails closed (Identity ADR 0003).

## Or register it with the Azure CLI

The same steps with `az`, run by an account that may register apps in the tenant. Replace `<origin>`:

```sh
az login --tenant <tenant-id> --allow-no-subscriptions

APP_ID="$(az ad app create \
  --display-name "meeting-assistant (dev)" \
  --sign-in-audience AzureADMyOrg \
  --web-redirect-uris "<origin>/api/auth/callback/microsoft" "<origin>/api/organization/admin-consent" \
  --query appId -o tsv)"

cat > optional-claims.json <<'JSON'
{ "idToken": [{ "name": "acct", "essential": false }, { "name": "email", "essential": false }] }
JSON
az ad app update --id "$APP_ID" --optional-claims @optional-claims.json

# Microsoft Graph: openid, profile, email, offline_access, User.Read (delegated); Calendars.Read, User.Read.All (application)
az ad app permission add --id "$APP_ID" --api 00000003-0000-0000-c000-000000000000 --api-permissions \
  37f7f235-527c-4136-accd-4a02d197296e=Scope \
  14dad69e-099b-42c9-810b-d002981feec1=Scope \
  64a6cdd6-aab1-4aaf-94b8-3cc8405e90d0=Scope \
  7427e0e9-2fba-42fe-b0c0-848c9e6a8182=Scope \
  e1fe6dd8-ba31-4d61-89e7-88639da4683d=Scope \
  798ee544-9d2d-430c-a058-570e29e34338=Role \
  df021288-bdef-4463-88db-98f22de89214=Role

az ad app credential reset --id "$APP_ID" --display-name dev --years 1 --query password -o tsv
```

The last command prints the client secret. `az account show --query tenantId -o tsv` prints the tenant id. Check the result in the admin center against the steps above.

## Give the values to the app

Locally, in `.env.local` (Git ignores it):

```sh
MICROSOFT_TENANT_ID=<Directory (tenant) ID>
MICROSOFT_CLIENT_ID=<Application (client) ID>
MICROSOFT_CLIENT_SECRET=<the secret's Value>
BOOTSTRAP_ADMIN_EMAIL=<your account's email in the test tenant>
```

For a deploy, put the same keys in `.env.production.local` or the deploy's secrets, with `AUTH_BASE_URL` set to `<origin>` ([deploy](deploy.md)). `pnpm env:check` with `APP_ENV=production` fails while one is missing.

Restart `pnpm dev`, open the web URL and choose **Sign in with Microsoft**. Sign in once with a member of the test tenant, once with an account of another tenant and once with a guest you invited: only the first gets in.

## When the secret expires

Create a new client secret under **Certificates & secrets**, replace `MICROSOFT_CLIENT_SECRET`, deploy, then delete the old secret.
