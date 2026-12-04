import { Postgres } from "@alchemy.run/better-auth/Postgres";
import { NodeHttpServer, NodeServices } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import { assert, describe, layer } from "@effect/vitest";
import { Auth, AuthSettings, BetterAuthUserAccounts } from "@meeting-assistant/auth";
import { DirectorySync, OrganizationStore } from "@meeting-assistant/core/organization";
import type { DirectorySyncApi } from "@meeting-assistant/core/organization";
import { OrganizationRepositoryLayer, sqlFileMigrations } from "@meeting-assistant/database";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { FakeMicrosoft365 } from "@meeting-assistant/microsoft-graph/testing";
import type { FakeMicrosoft365Api } from "@meeting-assistant/microsoft-graph/testing";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { Context, DateTime, Effect, Layer, Option, Redacted, Schema } from "effect";
import type { Scope } from "effect";
import {
  HttpEffect,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
  UrlParams,
} from "effect/http";
import { Migrator, SqlClient } from "effect/sql";

const ORIGIN = "http://localhost:23500";

const TENANT = "0b7e1d2c-3a4f-4b5c-8d6e-7f8091a2b3c4";

const OTHER_TENANT = "9c1f6a2e-5d4b-4e3a-9f8e-1a2b3c4d5e6f";

const POSTGRES_IMAGE = "postgres:17-alpine";

interface Answer {
  readonly status: number;
  readonly location: string;
  readonly cookie: string;
  readonly body: string;
}

type Send = (request: globalThis.Request) => Effect.Effect<Answer>;

interface DeploymentsApi {
  readonly production: Send;
  readonly local: Send;
  readonly microsoft: FakeMicrosoft365Api;
  readonly directorySync: DirectorySyncApi["run"];
  readonly members: Effect.Effect<
    ReadonlyArray<{ readonly userId: UserId; readonly email: string }>
  >;
  readonly userEmails: Effect.Effect<ReadonlyArray<string>>;
}

class Deployments extends Context.Service<Deployments, DeploymentsApi>()(
  "meeting-assistant/api/http/sign-in.integration.test/Deployments",
) {}

const startPostgres = Effect.acquireRelease(
  Effect.promise(() => new PostgreSqlContainer(POSTGRES_IMAGE).start()),
  (container) => Effect.promise(() => container.stop()),
);

const migrate = (url: string) =>
  Migrator.make({})({ loader: sqlFileMigrations }).pipe(
    Effect.provide(Layer.merge(PgClient.layer({ url: Redacted.make(url) }), NodeServices.layer)),
  );

const MicrosoftTokenEndpoint = HttpServer.serve(
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const form = yield* request.urlParamsBody;

    return HttpServerResponse.jsonUnsafe({
      access_token: "microsoft-access-token",
      id_token: Option.getOrElse(UrlParams.getFirst(form, "code"), () => ""),
      token_type: "Bearer",
      expires_in: 3600,
    });
  }),
).pipe(Layer.provideMerge(NodeHttpServer.layerTest));

const authOver = (url: string, authority: URL, devSignIn: boolean) =>
  Auth.layer.pipe(
    Layer.provide(Postgres(url, { migrate: false })),
    Layer.provide(
      AuthSettings.layer({
        baseUrl: Option.some(new URL(ORIGIN)),
        trustedOrigins: [],
        microsoft: Option.some({
          tenantId: TENANT,
          clientId: "meeting-assistant-test",
          clientSecret: Redacted.make("microsoft-client-secret"),
          authority,
        }),
        devSignIn,
        secret: Option.some(Redacted.make("sign-in-integration-test-secret-0123456789")),
      }),
    ),
  );

const serve = Effect.gen(function* () {
  const auth = yield* Auth;
  const context = yield* Effect.context<never>();

  const handler = HttpEffect.toWebHandlerWith<
    never,
    HttpServerRequest.HttpServerRequest | Scope.Scope
  >(context)(auth.handle);

  return (request: globalThis.Request) =>
    Effect.promise(async (): Promise<Answer> => {
      const response = await handler(request);

      return {
        status: response.status,
        location: response.headers.get("location") ?? "",
        cookie: response.headers
          .getSetCookie()
          .map((cookie) => cookie.split(";")[0])
          .join("; "),
        body: await response.text(),
      };
    });
});

const directoryOver = Effect.fnUntraced(function* (url: string, authority: URL) {
  return yield* Effect.gen(function* () {
    const sync = yield* DirectorySync;
    const store = yield* OrganizationStore;
    const sql = yield* SqlClient.SqlClient;

    yield* store.saveConnection({ connectedAt: yield* DateTime.now, connectedBy: Option.none() });

    return {
      directorySync: sync.run,
      members: Effect.map(store.load, ({ members }) =>
        members.map(({ userId, email }) => ({ userId, email })),
      ),
      userEmails: sql<{ readonly email: string }>`
        select "email" from "users" order by "email"
      `.pipe(
        Effect.map((rows) => rows.map((row) => row.email)),
        Effect.orDie,
      ),
    };
  }).pipe(
    Effect.provide(
      yield* Layer.build(
        DirectorySync.layer({ bootstrapAdminEmail: Option.none() }).pipe(
          Layer.provideMerge(OrganizationRepositoryLayer),
          Layer.provide(BetterAuthUserAccounts.layer),
          Layer.provide(authOver(url, authority, false)),
          Layer.provideMerge(PgClient.layer({ url: Redacted.make(url) })),
        ),
      ),
    ),
  );
});

const DeploymentsLayer = Layer.effect(
  Deployments,
  Effect.gen(function* () {
    const container = yield* startPostgres;
    const url = container.getConnectionUri();

    yield* migrate(url);

    const authority = new URL(HttpServer.formatAddress((yield* HttpServer.HttpServer).address));

    return {
      production: yield* serve.pipe(Effect.provide(authOver(url, authority, false))),
      local: yield* serve.pipe(Effect.provide(authOver(url, authority, true))),
      microsoft: yield* FakeMicrosoft365,
      ...(yield* directoryOver(url, authority)),
    };
  }),
).pipe(
  Layer.provide(MicrosoftTokenEndpoint),
  Layer.provide(FakeMicrosoft365.layer({ tenantId: TENANT })),
);

interface IdTokenClaims {
  readonly aud: string;
  readonly iss: string;
  readonly tid: string;
  readonly oid: string;
  readonly sub: string;
  readonly acct?: number;
  readonly name: string;
  readonly email: string;
}

const JWT_HEADER = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");

const idToken = (claims: IdTokenClaims) =>
  `${JWT_HEADER}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;

const memberClaims = (oid: string, email: string): IdTokenClaims => ({
  aud: "meeting-assistant-test",
  iss: `https://login.microsoftonline.com/${TENANT}/v2.0`,
  tid: TENANT,
  oid,
  sub: `subject-${oid}`,
  acct: 0,
  name: "Ana Member",
  email,
});

const post = (path: string, body: Readonly<Record<string, string>>, cookie = "") =>
  new Request(new URL(path, ORIGIN), {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify(body),
  });

const get = (path: string, cookie: string) =>
  new Request(new URL(path, ORIGIN), { headers: { cookie } });

const SocialRedirect = Schema.Struct({ url: Schema.String });

const SessionUser = Schema.NullOr(
  Schema.Struct({ user: Schema.Struct({ id: UserId, email: Schema.String }) }),
);

const json = <S extends Schema.Top>(schema: S, answer: Answer) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(answer.body);

const signInWithMicrosoft = (send: Send, claims: IdTokenClaims) =>
  Effect.gen(function* () {
    const started = yield* send(
      post("/api/auth/sign-in/social", {
        provider: "microsoft",
        callbackURL: `${ORIGIN}/todos`,
        errorCallbackURL: `${ORIGIN}/sign-in`,
      }),
    );

    const { url } = yield* json(SocialRedirect, started);
    const state = new URL(url).searchParams.get("state") ?? "";

    const callback = yield* send(
      get(
        `/api/auth/callback/microsoft?${new URLSearchParams({ code: idToken(claims), state }).toString()}`,
        started.cookie,
      ),
    );

    return { refusal: new URL(callback.location).searchParams.get("error"), ...callback };
  });

const sessionUser = (send: Send, cookie: string) =>
  Effect.flatMap(send(get("/api/auth/get-session", cookie)), (answer) => json(SessionUser, answer));

describe("Sign-in", () => {
  layer(DeploymentsLayer)((it) => {
    it.effect("signs a Member of the tenant in with Microsoft and keeps them on return", () =>
      Effect.gen(function* () {
        const { production } = yield* Deployments;
        const claims = memberClaims("oid-ana", "ana@contoso.example");

        const first = yield* signInWithMicrosoft(production, claims);
        const firstUser = yield* sessionUser(production, first.cookie);

        assert.strictEqual(first.location, `${ORIGIN}/todos`);
        assert.strictEqual(firstUser?.user.email, "ana@contoso.example");

        const again = yield* signInWithMicrosoft(production, claims);
        const againUser = yield* sessionUser(production, again.cookie);

        assert.strictEqual(againUser?.user.id, firstUser?.user.id);
      }),
    );

    it.effect("refuses an account from another tenant", () =>
      Effect.gen(function* () {
        const { production } = yield* Deployments;

        const refused = yield* signInWithMicrosoft(production, {
          ...memberClaims("oid-other", "olga@fabrikam.example"),
          tid: OTHER_TENANT,
          iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0`,
        });

        assert.strictEqual(refused.refusal, "wrong_tenant");
        assert.isNull(yield* sessionUser(production, refused.cookie));
      }),
    );

    it.effect("refuses an Entra guest of the tenant, and a token without acct", () =>
      Effect.gen(function* () {
        const { production } = yield* Deployments;
        const { acct: _acct, ...withoutAcct } = memberClaims("oid-nacct", "nina@contoso.example");

        const guest = yield* signInWithMicrosoft(production, {
          ...memberClaims("oid-guest", "gus@partner.example"),
          acct: 1,
        });

        const unknown = yield* signInWithMicrosoft(production, withoutAcct);

        assert.strictEqual(guest.refusal, "entra_guest");
        assert.strictEqual(unknown.refusal, "entra_guest");
      }),
    );

    it.effect("refuses a Member who has since become a guest at their next Sign-in", () =>
      Effect.gen(function* () {
        const { production } = yield* Deployments;
        const claims = memberClaims("oid-bea", "bea@contoso.example");

        yield* signInWithMicrosoft(production, claims);

        const refused = yield* signInWithMicrosoft(production, { ...claims, acct: 1 });

        assert.strictEqual(refused.refusal, "entra_guest");
      }),
    );

    it.effect("does not attach a Microsoft account to another User by email", () =>
      Effect.gen(function* () {
        const { local, production } = yield* Deployments;

        yield* local(post("/api/auth/dev/sign-in", { email: "cy@contoso.example", name: "Cy" }));

        const refused = yield* signInWithMicrosoft(
          production,
          memberClaims("oid-cy", "cy@contoso.example"),
        );

        assert.strictEqual(refused.refusal, "account_not_linked");
      }),
    );

    it.effect("serves no email and password routes and no other provider", () =>
      Effect.gen(function* () {
        const { production } = yield* Deployments;

        const statuses = yield* Effect.forEach(
          [
            post("/api/auth/sign-up/email", {
              name: "Eve",
              email: "eve@example.com",
              password: "correct-horse",
            }),
            post("/api/auth/sign-in/email", {
              email: "eve@example.com",
              password: "correct-horse",
            }),
            post("/api/auth/request-password-reset", { email: "eve@example.com" }),
            post("/api/auth/send-verification-email", { email: "eve@example.com" }),
            post("/api/auth/dev/sign-in", { email: "eve@example.com", name: "Eve" }),
          ],
          (request) => Effect.map(production(request), (answer) => answer.status),
        );

        const github = yield* production(
          post("/api/auth/sign-in/social", { provider: "github", callbackURL: `${ORIGIN}/` }),
        );

        assert.deepStrictEqual(statuses, [404, 404, 404, 404, 404]);
        assert.strictEqual(github.status, 404);
      }),
    );

    it.effect("signs anyone in by email through the dev sign-in when it is on", () =>
      Effect.gen(function* () {
        const { local } = yield* Deployments;

        const signedIn = yield* local(
          post("/api/auth/dev/sign-in", { email: "Demo@Example.com", name: "Demo Member" }),
        );

        const user = yield* sessionUser(local, signedIn.cookie);

        assert.strictEqual(signedIn.status, 200);
        assert.strictEqual(user?.user.email, "demo@example.com");
      }),
    );
  });
});

describe("Directory sync and Microsoft sign-in", () => {
  layer(DeploymentsLayer)((it) => {
    it.effect("makes a User for each Member it finds, and signs that Member in as that User", () =>
      Effect.gen(function* () {
        const { microsoft, directorySync, members, production } = yield* Deployments;

        yield* microsoft.grantConsent();

        const dora = yield* microsoft.addPerson({
          name: "Dora Member",
          email: "dora@contoso.example",
        });

        yield* directorySync;

        const synced = (yield* members).find((member) => member.email === dora.email);

        const signedIn = yield* signInWithMicrosoft(
          production,
          memberClaims(dora.objectId, dora.email),
        );

        const user = yield* sessionUser(production, signedIn.cookie);

        assert.isDefined(synced);
        assert.isNull(signedIn.refusal);
        assert.strictEqual(user?.user.id, synced?.userId);
      }),
    );

    it.effect("finds the User a Member made by signing in before the first Directory sync", () =>
      Effect.gen(function* () {
        const { microsoft, directorySync, members, production } = yield* Deployments;

        yield* microsoft.grantConsent();

        const eli = yield* microsoft.addPerson({
          name: "Eli Member",
          email: "eli@contoso.example",
        });

        const signedIn = yield* signInWithMicrosoft(
          production,
          memberClaims(eli.objectId, eli.email),
        );

        const user = yield* sessionUser(production, signedIn.cookie);

        yield* directorySync;

        const synced = (yield* members).find((member) => member.email === eli.email);

        assert.strictEqual(synced?.userId, user?.user.id);
      }),
    );

    it.effect("makes no second User when the directory is synced again", () =>
      Effect.gen(function* () {
        const { microsoft, directorySync, members, userEmails } = yield* Deployments;

        yield* microsoft.grantConsent();
        yield* microsoft.addPerson({ name: "Fay Member", email: "fay@contoso.example" });

        yield* directorySync;
        const first = yield* members;
        const usersAfterFirst = yield* userEmails;

        yield* directorySync;

        assert.deepStrictEqual(yield* members, first);
        assert.deepStrictEqual(yield* userEmails, usersAfterFirst);
        assert.strictEqual(
          usersAfterFirst.filter((email) => email === "fay@contoso.example").length,
          1,
        );
      }),
    );

    it.effect("never makes a User for a guest of the tenant", () =>
      Effect.gen(function* () {
        const { microsoft, directorySync, userEmails } = yield* Deployments;

        yield* microsoft.grantConsent();
        yield* microsoft.addPerson({ name: "Gil Member", email: "gil@contoso.example" });
        yield* microsoft.addPerson({
          name: "Gus Guest",
          email: "gus@partner.example",
          kind: "guest",
        });

        yield* directorySync;

        const emails = yield* userEmails;

        assert.include(emails, "gil@contoso.example");
        assert.notInclude(emails, "gus@partner.example");
      }),
    );
  });
});
