import {
  ConnectionNotGrantedError,
  Directory,
  DirectoryUnavailableError,
  EntraObjectId,
  MicrosoftTenant,
  MicrosoftUnavailableError,
} from "@meeting-assistant/core/organization";
import type { DirectoryPerson, DirectoryPersonKind } from "@meeting-assistant/core/organization";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import type { Duration } from "effect";

const CALENDARS_READ = "Calendars.Read";

const USER_READ_ALL = "User.Read.All";

const REQUIRED_ROLES: ReadonlyArray<string> = [CALENDARS_READ, USER_READ_ALL];

export interface FakePersonInput {
  readonly objectId?: EntraObjectId;
  readonly name: string;
  readonly email: string;
  readonly aliases?: ReadonlyArray<string>;
  readonly kind?: DirectoryPersonKind;
  readonly enabled?: boolean;
  readonly hasMailbox?: boolean;
}

export interface FakePerson {
  readonly objectId: EntraObjectId;
  readonly name: string;
  readonly email: string;
}

export interface FakePersonChange {
  readonly name?: string;
  readonly email?: string;
  readonly aliases?: ReadonlyArray<string>;
  readonly kind?: DirectoryPersonKind;
  readonly enabled?: boolean;
  readonly hasMailbox?: boolean;
}

export interface FakeConsent {
  readonly roles?: ReadonlyArray<string>;
  readonly visibleAfter?: Duration.Input;
}

export type FakeFailure = { readonly service: "directory" } | { readonly service: "tenant" };

export interface FakeMicrosoft365Options {
  readonly tenantId?: string;
  readonly clientId?: string;
  readonly redirectUri?: string;
}

export interface FakeMicrosoft365Api {
  readonly addPerson: (person: FakePersonInput) => Effect.Effect<FakePerson>;
  readonly updatePerson: (objectId: EntraObjectId, change: FakePersonChange) => Effect.Effect<void>;
  readonly removePerson: (objectId: EntraObjectId) => Effect.Effect<void>;
  readonly grantConsent: (consent?: FakeConsent) => Effect.Effect<void>;
  readonly answerAdminConsent: (
    consentUrl: string,
    decision: "approve" | "refuse",
  ) => Effect.Effect<string>;
  readonly failNext: (failure: FakeFailure, count?: number) => Effect.Effect<void>;
}

interface PersonState {
  readonly objectId: EntraObjectId;
  name: string;
  email: string;
  aliases: ReadonlyArray<string>;
  kind: DirectoryPersonKind;
  enabled: boolean;
  hasMailbox: boolean;
}

interface ConsentState {
  readonly roles: ReadonlyArray<string>;
  readonly visibleAt: DateTime.Utc;
}

const objectIdOf = (counter: number) =>
  EntraObjectId.make(`00000000-0000-4000-8000-${counter.toString(16).padStart(12, "0")}`);

const addressesOf = (person: PersonState): ReadonlyArray<string> => [
  ...new Set([person.email, ...person.aliases].map((address) => address.toLowerCase())),
];

const directoryPersonOf = (person: PersonState): DirectoryPerson => ({
  objectId: person.objectId,
  name: person.name,
  email: person.email,
  addresses: addressesOf(person),
  kind: person.kind,
  enabled: person.enabled,
});

const makeFake = (options: FakeMicrosoft365Options) =>
  Effect.sync(() => {
    const tenantId = options.tenantId ?? "11111111-2222-4333-8444-555555555555";
    const clientId = options.clientId ?? "22222222-3333-4444-8555-666666666666";

    const redirectUri =
      options.redirectUri ?? "https://meeting-assistant.test/api/organization/admin-consent";

    const people = new Map<EntraObjectId, PersonState>();
    const failures: Array<FakeFailure> = [];
    let consent = Option.none<ConsentState>();
    let counter = 0;

    const nextCounter = () => {
      counter += 1;

      return counter;
    };

    const consumeFailure = (matches: (failure: FakeFailure) => boolean): boolean => {
      const index = failures.findIndex(matches);

      if (index === -1) return false;

      failures.splice(index, 1);

      return true;
    };

    const grantedRoles = (now: DateTime.Utc): ReadonlyArray<string> =>
      Option.match(consent, {
        onNone: () => [],
        onSome: ({ roles, visibleAt }) =>
          DateTime.isGreaterThanOrEqualTo(now, visibleAt) ? roles : [],
      });

    const personOrDie = (objectId: EntraObjectId) =>
      Option.match(Option.fromNullishOr(people.get(objectId)), {
        onNone: () => Effect.die(`FakeMicrosoft365 has no person ${objectId}`),
        onSome: Effect.succeed,
      });

    const grant = (granted: FakeConsent, now: DateTime.Utc) => {
      consent = Option.some({
        roles: granted.roles ?? REQUIRED_ROLES,
        visibleAt: DateTime.addDuration(now, granted.visibleAfter ?? 0),
      });
    };

    const api: FakeMicrosoft365Api = {
      addPerson: Effect.fn("FakeMicrosoft365.addPerson")(function* (input: FakePersonInput) {
        const person: PersonState = {
          objectId: input.objectId ?? objectIdOf(nextCounter()),
          name: input.name,
          email: input.email,
          aliases: input.aliases ?? [],
          kind: input.kind ?? "member",
          enabled: input.enabled ?? true,
          hasMailbox: input.hasMailbox ?? true,
        };

        if (people.has(person.objectId)) {
          return yield* Effect.die(`FakeMicrosoft365 already has person ${person.objectId}`);
        }

        people.set(person.objectId, person);

        return { objectId: person.objectId, name: person.name, email: person.email };
      }),
      updatePerson: Effect.fn("FakeMicrosoft365.updatePerson")(function* (
        objectId: EntraObjectId,
        change: FakePersonChange,
      ) {
        const person = yield* personOrDie(objectId);

        person.name = change.name ?? person.name;
        person.email = change.email ?? person.email;
        person.aliases = change.aliases ?? person.aliases;
        person.kind = change.kind ?? person.kind;
        person.enabled = change.enabled ?? person.enabled;
        person.hasMailbox = change.hasMailbox ?? person.hasMailbox;
      }),
      removePerson: Effect.fn("FakeMicrosoft365.removePerson")(function* (objectId: EntraObjectId) {
        yield* personOrDie(objectId);
        people.delete(objectId);
      }),
      grantConsent: Effect.fn("FakeMicrosoft365.grantConsent")(function* (
        granted: FakeConsent = {},
      ) {
        grant(granted, yield* DateTime.now);
      }),
      answerAdminConsent: Effect.fn("FakeMicrosoft365.answerAdminConsent")(function* (
        consentUrl: string,
        decision: "approve" | "refuse",
      ) {
        const request = new URL(consentUrl);
        const state = request.searchParams.get("state") ?? "";
        const redirect = new URL(request.searchParams.get("redirect_uri") ?? redirectUri);

        if (decision === "refuse") {
          redirect.searchParams.set("error", "access_denied");
          redirect.searchParams.set(
            "error_description",
            "AADSTS65004: User declined to consent to access the app.",
          );
          redirect.searchParams.set("state", state);

          return redirect.toString();
        }

        grant({}, yield* DateTime.now);
        redirect.searchParams.set("admin_consent", "True");
        redirect.searchParams.set("tenant", tenantId);
        redirect.searchParams.set("state", state);

        return redirect.toString();
      }),
      failNext: Effect.fn("FakeMicrosoft365.failNext")(function* (failure: FakeFailure, count = 1) {
        yield* Effect.void;
        failures.push(...Array.from({ length: count }, () => failure));
      }),
    };

    const directory = Directory.of({
      listPeople: Effect.gen(function* () {
        const now = yield* DateTime.now;

        if (consumeFailure((failure) => failure.service === "directory")) {
          return yield* new DirectoryUnavailableError({ cause: "Graph answered 503" });
        }

        if (!grantedRoles(now).includes(USER_READ_ALL)) {
          return yield* new DirectoryUnavailableError({
            cause: "Graph answered 403: the app has no User.Read.All role",
          });
        }

        return [...people.values()].map(directoryPersonOf);
      }).pipe(Effect.withSpan("FakeMicrosoft365.listPeople")),
    });

    const tenant = MicrosoftTenant.of({
      adminConsentUrl: (state) => {
        const url = new URL(`https://login.microsoftonline.com/${tenantId}/v2.0/adminconsent`);

        url.searchParams.set("client_id", clientId);
        url.searchParams.set("scope", "https://graph.microsoft.com/.default");
        url.searchParams.set("redirect_uri", redirectUri);
        url.searchParams.set("state", state);

        return url.toString();
      },
      verifyConnection: Effect.gen(function* () {
        const now = yield* DateTime.now;

        if (consumeFailure((failure) => failure.service === "tenant")) {
          return yield* new MicrosoftUnavailableError({ cause: "the token endpoint answered 503" });
        }

        const roles = grantedRoles(now);
        const missingRoles = REQUIRED_ROLES.filter((role) => !roles.includes(role));

        if (missingRoles.length > 0) {
          return yield* new ConnectionNotGrantedError({ missingRoles });
        }
      }).pipe(Effect.withSpan("FakeMicrosoft365.verifyConnection")),
    });

    return Context.make(FakeMicrosoft365, api).pipe(
      Context.add(Directory, directory),
      Context.add(MicrosoftTenant, tenant),
    );
  });

export class FakeMicrosoft365 extends Context.Service<FakeMicrosoft365, FakeMicrosoft365Api>()(
  "meeting-assistant/microsoft-graph/testing/FakeMicrosoft365",
) {
  static readonly layer = (options: FakeMicrosoft365Options = {}) =>
    Layer.effectContext(makeFake(options));
}
