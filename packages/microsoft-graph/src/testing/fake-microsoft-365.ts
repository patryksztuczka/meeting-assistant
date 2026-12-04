import {
  CalendarSource,
  CalendarSourceError,
  CalendarSubscriptionError,
  CalendarSubscriptions,
  DeltaCursorExpiredError,
  SubscriptionGoneError,
} from "@meeting-assistant/core/calendar";
import type {
  DeltaCursor,
  GraphEventId,
  GraphSubscription,
  ICalUId,
  LifecycleEvent,
  SubscriptionId,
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
import { Context, DateTime, Effect, Layer, Option, Redacted, Result, identity } from "effect";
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
  CopyNotice,
} from "./fake-calendars.ts";
import { fakeSubscriptions } from "./fake-subscriptions.ts";
import type { FakeNotificationPost } from "./fake-subscriptions.ts";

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
  | { readonly service: "subscriptions" }
  | { readonly service: "directory" }
  | { readonly service: "tenant" };

export interface FakeMicrosoft365Options {
  readonly tenantId?: string;
  readonly clientId?: string;
  readonly redirectUri?: string;
  readonly subscriptionsEnabled?: boolean;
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
  readonly dropNotifications: (drop: boolean) => Effect.Effect<void>;
  readonly delayNotifications: (delay: Duration.Input) => Effect.Effect<void>;
  readonly sendLifecycleNotification: (
    mailbox: EntraObjectId,
    event: LifecycleEvent,
    delay?: Duration.Input,
  ) => Effect.Effect<void>;
  readonly expireSubscription: (mailbox: EntraObjectId) => Effect.Effect<void>;
  readonly subscriptionsOf: (
    mailbox: EntraObjectId,
  ) => Effect.Effect<ReadonlyArray<GraphSubscription>>;
  readonly takeDueNotifications: Effect.Effect<ReadonlyArray<FakeNotificationPost>>;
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

    const consumeFailure = (service: "subscriptions" | "directory" | "tenant"): boolean =>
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
    const subscriptions = fakeSubscriptions(tenantId);

    const changeCalendars = <A>(
      change: (now: DateTime.Utc) => A,
      notices: (result: A) => ReadonlyArray<CopyNotice>,
    ) =>
      Effect.map(DateTime.now, (now) => {
        const result = change(now);

        subscriptions.notifyChanges(notices(result), now);

        return result;
      });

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
      createEvent: (request) =>
        changeCalendars(
          (now) => calendars.create(request, now),
          ({ notices }) => notices,
        ).pipe(
          Effect.map(({ event }) => event),
          Effect.withSpan("FakeMicrosoft365.createEvent"),
        ),
      move: (iCalUId, times) =>
        changeCalendars((now) => calendars.move(iCalUId, times, now), identity).pipe(
          Effect.asVoid,
          Effect.withSpan("FakeMicrosoft365.move"),
        ),
      update: (iCalUId, change) =>
        changeCalendars(
          (now) => calendars.update(iCalUId, change, now),
          ({ notices }) => notices,
        ).pipe(
          Effect.map(({ event }) => event),
          Effect.withSpan("FakeMicrosoft365.update"),
        ),
      cancel: (iCalUId, cancelOptions = {}) =>
        changeCalendars(
          (now) => calendars.cancel(iCalUId, cancelOptions.attendeeCopies ?? "cancelled", now),
          identity,
        ).pipe(Effect.asVoid, Effect.withSpan("FakeMicrosoft365.cancel")),
      respond: (iCalUId, person, response, at) =>
        changeCalendars(
          (now) => calendars.respond(iCalUId, person, response, at ?? now, now),
          identity,
        ).pipe(Effect.asVoid, Effect.withSpan("FakeMicrosoft365.respond")),
      inviteToOccurrence: (iCalUId, attendee) =>
        changeCalendars(
          (now) => calendars.inviteToOccurrence(iCalUId, attendee, now),
          identity,
        ).pipe(Effect.asVoid, Effect.withSpan("FakeMicrosoft365.inviteToOccurrence")),
      removeFromCalendar: (iCalUId, person) =>
        changeCalendars((now) => calendars.removeFromCalendar(iCalUId, person, now), identity).pipe(
          Effect.asVoid,
          Effect.withSpan("FakeMicrosoft365.removeFromCalendar"),
        ),
      eventIdOf: (iCalUId, person) => Effect.sync(() => calendars.copyIdOf(iCalUId, person)),
      expireDeltaCursors: (mailbox) => Effect.sync(() => calendars.expireCursors(mailbox)),
      dropNotifications: (drop) => Effect.sync(() => subscriptions.dropChanges(drop)),
      delayNotifications: (delay) => Effect.sync(() => subscriptions.delayChanges(delay)),
      sendLifecycleNotification: Effect.fn("FakeMicrosoft365.sendLifecycleNotification")(function* (
        mailbox: EntraObjectId,
        event: LifecycleEvent,
        delay: Duration.Input = 0,
      ) {
        const sent = subscriptions.sendLifecycle(mailbox, event, delay, yield* DateTime.now);

        if (sent === 0) {
          return yield* Effect.die(`FakeMicrosoft365 has no Graph Subscription for ${mailbox}`);
        }
      }),
      expireSubscription: Effect.fn("FakeMicrosoft365.expireSubscription")(function* (
        mailbox: EntraObjectId,
      ) {
        subscriptions.expire(mailbox, yield* DateTime.now);
      }),
      subscriptionsOf: Effect.fn("FakeMicrosoft365.subscriptionsOf")(function* (
        mailbox: EntraObjectId,
      ) {
        return subscriptions
          .activeOf(mailbox, yield* DateTime.now)
          .map(({ id, expiresAt }) => ({ id, expiresAt }));
      }),
      takeDueNotifications: Effect.map(DateTime.now, subscriptions.takeDue).pipe(
        Effect.withSpan("FakeMicrosoft365.takeDueNotifications"),
      ),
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

    type SubscriptionOperation = "create" | "renew" | "reauthorize" | "remove";

    const subscriptionError = (
      operation: SubscriptionOperation,
      retryable: boolean,
      cause: string,
    ) => new CalendarSubscriptionError({ operation, retryable, cause });

    const injectedSubscriptionFailure = (operation: SubscriptionOperation) =>
      consumeFailure("subscriptions")
        ? Effect.fail(subscriptionError(operation, true, "Graph answered 503"))
        : Effect.void;

    const activeOrGone = (id: SubscriptionId, now: DateTime.Utc) =>
      Effect.fromOption(Option.fromNullishOr(subscriptions.active(id, now))).pipe(
        Effect.mapError(() => new SubscriptionGoneError({ subscriptionId: id })),
      );

    const outOfRange = (operation: SubscriptionOperation) =>
      subscriptionError(operation, false, "Graph answered 400: expirationDateTime is out of range");

    const subscriptionsEnabled = options.subscriptionsEnabled ?? true;

    const calendarSubscriptions = CalendarSubscriptions.of({
      enabled: subscriptionsEnabled,
      create: Effect.fn("FakeMicrosoft365.createSubscription")(function* (
        mailbox: EntraObjectId,
        clientState: Redacted.Redacted<string>,
        expiresAt: DateTime.Utc,
      ) {
        const now = yield* DateTime.now;

        yield* injectedSubscriptionFailure("create");

        if (!subscriptionsEnabled) {
          return yield* subscriptionError("create", false, "no notification URL is configured");
        }

        yield* readableMailbox(mailbox).pipe(
          Effect.mapError((error) =>
            subscriptionError("create", false, `Graph refused the mailbox: ${error.reason}`),
          ),
        );

        if (!subscriptions.withinLifetime(expiresAt, now)) return yield* outOfRange("create");

        return subscriptions.create(mailbox, Redacted.value(clientState), expiresAt);
      }),
      renew: Effect.fn("FakeMicrosoft365.renewSubscription")(function* (
        id: SubscriptionId,
        expiresAt: DateTime.Utc,
      ) {
        const now = yield* DateTime.now;

        yield* injectedSubscriptionFailure("renew");
        const subscription = yield* activeOrGone(id, now);

        if (!subscriptions.withinLifetime(expiresAt, now)) return yield* outOfRange("renew");

        subscription.expiresAt = expiresAt;

        return { id, expiresAt };
      }),
      reauthorize: Effect.fn("FakeMicrosoft365.reauthorizeSubscription")(function* (
        id: SubscriptionId,
      ) {
        const now = yield* DateTime.now;

        yield* injectedSubscriptionFailure("reauthorize");
        const subscription = yield* activeOrGone(id, now);

        subscription.needsReauthorization = false;
      }),
      remove: Effect.fn("FakeMicrosoft365.removeSubscription")(function* (id: SubscriptionId) {
        yield* injectedSubscriptionFailure("remove");
        subscriptions.remove(id);
      }),
    });

    return Context.make(FakeMicrosoft365, api).pipe(
      Context.add(CalendarSource, calendarSource),
      Context.add(CalendarSubscriptions, calendarSubscriptions),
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
