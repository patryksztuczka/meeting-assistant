import {
  CalendarSource,
  CalendarSourceError,
  DeltaCursorExpiredError,
} from "@meeting-assistant/core/calendar";
import type {
  DeltaCursor,
  GraphEventId,
  ICalUId,
  TimeWindow,
} from "@meeting-assistant/core/calendar";
import {
  ConnectionNotGrantedError,
  Directory,
  DirectoryUnavailableError,
  EntraObjectId,
  MicrosoftTenant,
  MicrosoftUnavailableError,
} from "@meeting-assistant/core/organization";
import type { DirectoryPerson, DirectoryPersonKind } from "@meeting-assistant/core/organization";
import { Context, DateTime, Effect, Layer, Option, Result } from "effect";
import type { Duration } from "effect";

import { fakeCalendars } from "./fake-calendars.ts";
import type {
  AttendeeCopies,
  FakeAttendee,
  FakeContact,
  FakeEvent,
  FakeEventChange,
  FakeEventRequest,
  FakeEventTimes,
  FakeResponse,
} from "./fake-calendars.ts";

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

export interface FakeCalendarFailure {
  readonly service: "calendar";
  readonly reason: "forbidden" | "unavailable";
  readonly mailbox?: EntraObjectId;
}

export type FakeFailure =
  | FakeCalendarFailure
  | { readonly service: "directory" }
  | { readonly service: "tenant" };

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
  readonly createEvent: (request: FakeEventRequest) => Effect.Effect<FakeEvent>;
  readonly move: (iCalUId: ICalUId, times: FakeEventTimes) => Effect.Effect<void>;
  readonly update: (iCalUId: ICalUId, change: FakeEventChange) => Effect.Effect<FakeEvent>;
  readonly cancel: (
    iCalUId: ICalUId,
    options?: { readonly attendeeCopies?: AttendeeCopies },
  ) => Effect.Effect<void>;
  readonly respond: (
    iCalUId: ICalUId,
    person: FakeContact,
    response: FakeResponse,
    at?: DateTime.Utc,
  ) => Effect.Effect<void>;
  readonly inviteToOccurrence: (iCalUId: ICalUId, attendee: FakeAttendee) => Effect.Effect<void>;
  readonly removeFromCalendar: (iCalUId: ICalUId, person: FakeContact) => Effect.Effect<void>;
  readonly eventIdOf: (
    iCalUId: ICalUId,
    person: FakeContact,
  ) => Effect.Effect<Option.Option<GraphEventId>>;
  readonly expireDeltaCursors: (mailbox: EntraObjectId) => Effect.Effect<void>;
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

    const takeFailure = <F extends FakeFailure>(
      matches: (failure: FakeFailure) => failure is F,
    ): Option.Option<F> => {
      const index = failures.findIndex(matches);

      return index === -1
        ? Option.none()
        : Option.filter(Option.fromNullishOr(failures.splice(index, 1)[0]), matches);
    };

    const consumeFailure = (service: "directory" | "tenant"): boolean =>
      Option.isSome(takeFailure((failure): failure is FakeFailure => failure.service === service));

    const mailboxOf = (address: string) =>
      Option.map(
        Option.fromNullishOr(
          [...people.values()].find(
            (person) => person.hasMailbox && addressesOf(person).includes(address.toLowerCase()),
          ),
        ),
        (person) => person.objectId,
      );

    const calendars = fakeCalendars(tenantId, mailboxOf);

    const readableMailbox = Effect.fn("FakeMicrosoft365.readableMailbox")(function* (
      mailbox: EntraObjectId,
    ) {
      const now = yield* DateTime.now;

      const failure = takeFailure(
        (candidate): candidate is FakeCalendarFailure =>
          candidate.service === "calendar" &&
          (candidate.mailbox === undefined || candidate.mailbox === mailbox),
      );

      if (Option.isSome(failure)) {
        return yield* new CalendarSourceError({
          mailbox,
          reason: failure.value.reason,
          retryable: failure.value.reason === "unavailable",
          cause: `Graph refused the read of ${mailbox}`,
        });
      }

      if (!grantedRoles(now).includes(CALENDARS_READ)) {
        return yield* new CalendarSourceError({
          mailbox,
          reason: "forbidden",
          retryable: false,
          cause: "Graph answered 403: the app has no Calendars.Read role",
        });
      }

      const person = people.get(mailbox);

      if (person === undefined || !person.hasMailbox) {
        return yield* new CalendarSourceError({
          mailbox,
          reason: "no_mailbox",
          retryable: false,
          cause: "Graph answered 404 MailboxNotEnabledForRESTAPI",
        });
      }
    });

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
      createEvent: Effect.fn("FakeMicrosoft365.createEvent")(function* (request: FakeEventRequest) {
        return calendars.create(request, yield* DateTime.now).event;
      }),
      move: Effect.fn("FakeMicrosoft365.move")(function* (iCalUId: ICalUId, times: FakeEventTimes) {
        calendars.move(iCalUId, times, yield* DateTime.now);
      }),
      update: Effect.fn("FakeMicrosoft365.update")(function* (
        iCalUId: ICalUId,
        change: FakeEventChange,
      ) {
        return calendars.update(iCalUId, change, yield* DateTime.now).event;
      }),
      cancel: Effect.fn("FakeMicrosoft365.cancel")(function* (
        iCalUId: ICalUId,
        options: { readonly attendeeCopies?: AttendeeCopies } = {},
      ) {
        calendars.cancel(iCalUId, options.attendeeCopies ?? "cancelled", yield* DateTime.now);
      }),
      respond: Effect.fn("FakeMicrosoft365.respond")(function* (
        iCalUId: ICalUId,
        person: FakeContact,
        response: FakeResponse,
        at?: DateTime.Utc,
      ) {
        const now = yield* DateTime.now;

        calendars.respond(iCalUId, person, response, at ?? now, now);
      }),
      inviteToOccurrence: Effect.fn("FakeMicrosoft365.inviteToOccurrence")(function* (
        iCalUId: ICalUId,
        attendee: FakeAttendee,
      ) {
        calendars.inviteToOccurrence(iCalUId, attendee, yield* DateTime.now);
      }),
      removeFromCalendar: Effect.fn("FakeMicrosoft365.removeFromCalendar")(function* (
        iCalUId: ICalUId,
        person: FakeContact,
      ) {
        calendars.removeFromCalendar(iCalUId, person, yield* DateTime.now);
      }),
      eventIdOf: (iCalUId, person) => Effect.sync(() => calendars.copyIdOf(iCalUId, person)),
      expireDeltaCursors: (mailbox) => Effect.sync(() => calendars.expireCursors(mailbox)),
      failNext: Effect.fn("FakeMicrosoft365.failNext")(function* (failure: FakeFailure, count = 1) {
        yield* Effect.void;
        failures.push(...Array.from({ length: count }, () => failure));
      }),
    };

    const directory = Directory.of({
      listPeople: Effect.gen(function* () {
        const now = yield* DateTime.now;

        if (consumeFailure("directory")) {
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

        if (consumeFailure("tenant")) {
          return yield* new MicrosoftUnavailableError({ cause: "the token endpoint answered 503" });
        }

        const roles = grantedRoles(now);
        const missingRoles = REQUIRED_ROLES.filter((role) => !roles.includes(role));

        if (missingRoles.length > 0) {
          return yield* new ConnectionNotGrantedError({ missingRoles });
        }
      }).pipe(Effect.withSpan("FakeMicrosoft365.verifyConnection")),
    });

    const calendarSource = CalendarSource.of({
      getEvent: Effect.fn("FakeMicrosoft365.getEvent")(function* (
        mailbox: EntraObjectId,
        id: GraphEventId,
      ) {
        yield* readableMailbox(mailbox);

        return calendars.getEvent(mailbox, id);
      }),
      listWindow: Effect.fn("FakeMicrosoft365.listWindow")(function* (
        mailbox: EntraObjectId,
        window: TimeWindow,
      ) {
        yield* readableMailbox(mailbox);

        return calendars.listWindow(mailbox, window);
      }),
      listOccurrences: Effect.fn("FakeMicrosoft365.listOccurrences")(function* (
        mailbox: EntraObjectId,
        seriesMasterId: GraphEventId,
        window: TimeWindow,
      ) {
        yield* readableMailbox(mailbox);

        return calendars.listOccurrences(mailbox, seriesMasterId, window);
      }),
      readChanges: Effect.fn("FakeMicrosoft365.readChanges")(function* (
        mailbox: EntraObjectId,
        window: TimeWindow,
        cursor: Option.Option<DeltaCursor>,
      ) {
        yield* readableMailbox(mailbox);

        return yield* Result.match(calendars.readChanges(mailbox, window, cursor), {
          onFailure: () => Effect.fail(new DeltaCursorExpiredError({ mailbox })),
          onSuccess: Effect.succeed,
        });
      }),
    });

    return Context.make(FakeMicrosoft365, api).pipe(
      Context.add(CalendarSource, calendarSource),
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
