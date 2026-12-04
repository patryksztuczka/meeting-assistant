import { assert, describe, it } from "@effect/vitest";
import {
  CalendarSubscriptions,
  GraphEventId,
  SubscriptionId,
} from "@meeting-assistant/core/calendar";
import type { GraphSubscription } from "@meeting-assistant/core/calendar";
import { DateTime, Effect, Option, Redacted, Schema } from "effect";
import { TestClock } from "effect/testing";

import { FakeMicrosoft365 } from "./fake-microsoft-365.ts";
import type { FakePerson } from "./fake-microsoft-365.ts";
import type { FakeNotificationPost } from "./fake-subscriptions.ts";

const TenantId = Schema.String.pipe(Schema.brand("TenantId"));

const tenantId = TenantId.make("9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f");

const at = (time: string, day = 4) =>
  DateTime.makeUnsafe(`2026-12-${String(day).padStart(2, "0")}T${time}:00Z`);

const inTenant = Effect.provide(FakeMicrosoft365.layer({ tenantId }));

const ChangeNotifications = Schema.fromJsonString(
  Schema.Struct({
    value: Schema.Array(
      Schema.Struct({
        subscriptionId: SubscriptionId,
        subscriptionExpirationDateTime: Schema.String,
        changeType: Schema.String,
        resource: Schema.String,
        resourceData: Schema.Struct({
          "@odata.type": Schema.String,
          "@odata.id": Schema.String,
          id: GraphEventId,
        }),
        clientState: Schema.String,
        tenantId: TenantId,
      }),
    ),
  }),
);

const LifecycleNotifications = Schema.fromJsonString(
  Schema.Struct({
    value: Schema.Array(
      Schema.Struct({
        subscriptionId: SubscriptionId,
        subscriptionExpirationDateTime: Schema.String,
        lifecycleEvent: Schema.String,
        clientState: Schema.String,
        tenantId: TenantId,
      }),
    ),
  }),
);

const changesIn = (posts: ReadonlyArray<FakeNotificationPost>) =>
  Effect.forEach(
    posts.filter((post) => post.route === "notifications"),
    (post) => Schema.decodeEffect(ChangeNotifications)(post.body),
  ).pipe(
    Effect.map((bodies) => bodies.flatMap((body) => body.value)),
    Effect.orDie,
  );

const lifecycleIn = (posts: ReadonlyArray<FakeNotificationPost>) =>
  Effect.forEach(
    posts.filter((post) => post.route === "lifecycle"),
    (post) => Schema.decodeEffect(LifecycleNotifications)(post.body),
  ).pipe(
    Effect.map((bodies) => bodies.flatMap((body) => body.value)),
    Effect.orDie,
  );

const tenant = Effect.gen(function* () {
  const m365 = yield* FakeMicrosoft365;
  const subscriptions = yield* CalendarSubscriptions;

  yield* TestClock.setTime(DateTime.toEpochMillis(at("08:00")));
  yield* m365.grantConsent();
  const ana = yield* m365.addPerson({ name: "Ana Nowak", email: "ana@contoso.com" });
  const ben = yield* m365.addPerson({ name: "Ben Brown", email: "ben@contoso.com" });

  const subscribe = (person: FakePerson, secret = `secret-of-${person.name}`) =>
    subscriptions
      .create(person.objectId, Redacted.make(secret), at("08:00", 10))
      .pipe(Effect.orDie);

  const idOf = (iCalUId: Parameters<typeof m365.eventIdOf>[0], person: FakePerson) =>
    Effect.map(m365.eventIdOf(iCalUId, person), Option.getOrThrow);

  const meeting = m365.createEvent({
    organizer: ana,
    attendees: [{ person: ben }],
    startsAt: at("10:00"),
    endsAt: at("10:30"),
    meetingLink: "teams",
  });

  return { m365, subscriptions, ana, ben, subscribe, idOf, meeting };
});

describe("FakeMicrosoft365 Graph Subscriptions", () => {
  it.effect("creates one for a mailbox and lists it until it expires", () =>
    Effect.gen(function* () {
      const { m365, ana, subscribe } = yield* tenant;

      const subscription = yield* subscribe(ana);
      const listed = yield* m365.subscriptionsOf(ana.objectId);
      yield* TestClock.setTime(DateTime.toEpochMillis(at("08:00", 10)));
      const afterExpiry = yield* m365.subscriptionsOf(ana.objectId);

      assert.deepStrictEqual(subscription.expiresAt, at("08:00", 10));
      assert.deepStrictEqual(listed, [subscription]);
      assert.deepStrictEqual(afterExpiry, []);
    }).pipe(inTenant),
  );

  it.effect("renews a live one and answers gone for an expired or lost one", () =>
    Effect.gen(function* () {
      const { m365, subscriptions, ana, ben, subscribe } = yield* tenant;

      const anas = yield* subscribe(ana);
      const bens = yield* subscribe(ben);
      const renewed = yield* subscriptions.renew(anas.id, at("08:00", 11));
      yield* m365.expireSubscription(ben.objectId);
      const lost = yield* Effect.flip(subscriptions.renew(bens.id, at("08:00", 11)));
      yield* TestClock.setTime(DateTime.toEpochMillis(at("08:00", 11)));
      const expired = yield* Effect.flip(subscriptions.renew(anas.id, at("08:00", 12)));

      assert.deepStrictEqual(renewed, { id: anas.id, expiresAt: at("08:00", 11) });
      assert.strictEqual(lost._tag, "SubscriptionGoneError");
      assert.strictEqual(expired._tag, "SubscriptionGoneError");
    }).pipe(inTenant),
  );

  it.effect("refuses an expiry past Graph's limit of 10080 minutes", () =>
    Effect.gen(function* () {
      const { subscriptions, ana } = yield* tenant;

      const atLimit = yield* subscriptions.create(
        ana.objectId,
        Redacted.make("s"),
        DateTime.add(at("08:00"), { minutes: 10_080 }),
      );

      const tooLong = yield* Effect.flip(
        subscriptions.create(
          ana.objectId,
          Redacted.make("s"),
          DateTime.add(at("08:00"), { minutes: 10_081 }),
        ),
      );

      const renewTooLong = yield* Effect.flip(
        subscriptions.renew(atLimit.id, DateTime.add(at("08:00"), { minutes: 10_081 })),
      );

      assert.strictEqual(tooLong._tag, "CalendarSubscriptionError");
      assert.isFalse(tooLong.retryable);
      assert.strictEqual(renewTooLong._tag, "CalendarSubscriptionError");
    }).pipe(inTenant),
  );

  it.effect("refuses a mailbox it cannot read, and fails retryably when told to", () =>
    Effect.gen(function* () {
      const { m365, subscriptions, ana } = yield* tenant;

      const noMailbox = yield* m365.addPerson({
        name: "No Mailbox",
        email: "nomail@contoso.com",
        hasMailbox: false,
      });

      const refused = yield* Effect.flip(
        subscriptions.create(noMailbox.objectId, Redacted.make("s"), at("08:00", 10)),
      );

      yield* m365.failNext({ service: "subscriptions" });

      const unavailable = yield* Effect.flip(
        subscriptions.create(ana.objectId, Redacted.make("s"), at("08:00", 10)),
      );

      yield* subscriptions.create(ana.objectId, Redacted.make("s"), at("08:00", 10));

      assert.deepStrictEqual([refused.operation, refused.retryable], ["create", false]);
      assert.deepStrictEqual([unavailable.operation, unavailable.retryable], ["create", true]);
    }).pipe(inTenant),
  );

  it.effect("is switched off when the app has no notification URL", () =>
    Effect.gen(function* () {
      const m365 = yield* FakeMicrosoft365;
      const subscriptions = yield* CalendarSubscriptions;

      yield* m365.grantConsent();
      const ana = yield* m365.addPerson({ name: "Ana", email: "ana@contoso.com" });

      const error = yield* Effect.flip(
        subscriptions.create(ana.objectId, Redacted.make("s"), at("08:00", 1)),
      );

      assert.isFalse(subscriptions.enabled);
      assert.strictEqual(error._tag, "CalendarSubscriptionError");
    }).pipe(Effect.provide(FakeMicrosoft365.layer({ subscriptionsEnabled: false }))),
  );

  it.effect("stops notifying once removed, and removing twice is fine", () =>
    Effect.gen(function* () {
      const { m365, subscriptions, ana, subscribe, meeting } = yield* tenant;

      const subscription = yield* subscribe(ana);
      yield* subscriptions.remove(subscription.id);
      yield* subscriptions.remove(subscription.id);
      yield* meeting;

      assert.deepStrictEqual(yield* m365.takeDueNotifications, []);
      assert.deepStrictEqual(yield* m365.subscriptionsOf(ana.objectId), []);
    }).pipe(inTenant),
  );
});

describe("FakeMicrosoft365 Change notifications", () => {
  it.effect("posts one per subscribed copy in Graph's shape, with its clientState", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, subscribe, idOf, meeting } = yield* tenant;

      const anas = yield* subscribe(ana, "ana-secret");
      const bens = yield* subscribe(ben, "ben-secret");
      const created = yield* meeting;
      const posts = yield* m365.takeDueNotifications;
      const notifications = yield* changesIn(posts);
      const anaId = yield* idOf(created.iCalUId, ana);
      const benId = yield* idOf(created.iCalUId, ben);

      assert.deepStrictEqual(
        posts.map((post) => post.route),
        ["notifications"],
      );
      assert.deepStrictEqual(notifications, [
        {
          subscriptionId: anas.id,
          subscriptionExpirationDateTime: "2026-12-10T08:00:00.000Z",
          changeType: "created",
          resource: `Users/${ana.objectId}/Events/${anaId}`,
          resourceData: {
            "@odata.type": "#Microsoft.Graph.Event",
            "@odata.id": `Users/${ana.objectId}/Events/${anaId}`,
            id: anaId,
          },
          clientState: "ana-secret",
          tenantId,
        },
        {
          subscriptionId: bens.id,
          subscriptionExpirationDateTime: "2026-12-10T08:00:00.000Z",
          changeType: "created",
          resource: `Users/${ben.objectId}/Events/${benId}`,
          resourceData: {
            "@odata.type": "#Microsoft.Graph.Event",
            "@odata.id": `Users/${ben.objectId}/Events/${benId}`,
            id: benId,
          },
          clientState: "ben-secret",
          tenantId,
        },
      ]);
      assert.deepStrictEqual(yield* m365.takeDueNotifications, []);
    }).pipe(inTenant),
  );

  it.effect("notifies only mailboxes with a Graph Subscription", () =>
    Effect.gen(function* () {
      const { m365, ben, subscribe, meeting } = yield* tenant;

      yield* subscribe(ben);
      yield* meeting;
      const notifications = yield* changesIn(yield* m365.takeDueNotifications);

      assert.deepStrictEqual(
        notifications.map((notification) => notification.resource.split("/")[1]),
        [ben.objectId],
      );
    }).pipe(inTenant),
  );

  it.effect("says updated for a move and deleted for the Organizer's cancelled copy", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, subscribe, meeting } = yield* tenant;

      yield* subscribe(ana);
      yield* subscribe(ben);
      const created = yield* meeting;
      yield* m365.takeDueNotifications;
      yield* m365.move(created.iCalUId, { startsAt: at("11:00") });
      const moved = yield* changesIn(yield* m365.takeDueNotifications);
      yield* m365.cancel(created.iCalUId);
      const cancelled = yield* changesIn(yield* m365.takeDueNotifications);

      assert.deepStrictEqual(
        moved.map((notification) => notification.changeType),
        ["updated", "updated"],
      );
      assert.deepStrictEqual(
        cancelled.map((notification) => notification.changeType),
        ["deleted", "updated"],
      );
    }).pipe(inTenant),
  );

  it.effect(
    "names the series master for Series changes and the Occurrence for one Occurrence",
    () =>
      Effect.gen(function* () {
        const { m365, ana, ben, subscribe, idOf } = yield* tenant;

        yield* subscribe(ben);

        const series = yield* m365.createEvent({
          organizer: ana,
          attendees: [{ person: ben }],
          startsAt: at("09:00"),
          endsAt: at("09:15"),
          meetingLink: "teams",
          dailyOccurrences: 5,
        });

        const created = yield* changesIn(yield* m365.takeDueNotifications);
        const second = Option.getOrThrow(Option.fromNullishOr(series.occurrences[1]));
        yield* m365.move(second, { startsAt: at("10:00", 5) });
        const moved = yield* changesIn(yield* m365.takeDueNotifications);

        assert.deepStrictEqual(
          created.map((notification) => notification.resourceData.id),
          [yield* idOf(series.iCalUId, ben)],
        );
        assert.deepStrictEqual(
          moved.map((notification) => notification.resourceData.id),
          [yield* idOf(second, ben)],
        );
      }).pipe(inTenant),
  );

  it.effect("holds notifications back for the configured delay", () =>
    Effect.gen(function* () {
      const { m365, ben, subscribe, meeting } = yield* tenant;

      yield* subscribe(ben);
      yield* m365.delayNotifications("45 seconds");
      yield* meeting;
      const early = yield* m365.takeDueNotifications;
      yield* TestClock.adjust("45 seconds");
      const due = yield* changesIn(yield* m365.takeDueNotifications);

      assert.deepStrictEqual(early, []);
      assert.strictEqual(due.length, 1);
    }).pipe(inTenant),
  );

  it.effect("drops notifications while told to, and sends again after", () =>
    Effect.gen(function* () {
      const { m365, ben, subscribe, meeting } = yield* tenant;

      yield* subscribe(ben);
      yield* m365.dropNotifications(true);
      const created = yield* meeting;
      yield* TestClock.adjust("1 hour");
      const dropped = yield* m365.takeDueNotifications;
      yield* m365.dropNotifications(false);
      yield* m365.move(created.iCalUId, { startsAt: at("11:00") });
      const sent = yield* changesIn(yield* m365.takeDueNotifications);

      assert.deepStrictEqual(dropped, []);
      assert.deepStrictEqual(
        sent.map((notification) => notification.changeType),
        ["updated"],
      );
    }).pipe(inTenant),
  );
});

describe("FakeMicrosoft365 lifecycle notifications", () => {
  const lifecycleOf = (subscription: GraphSubscription, lifecycleEvent: string) => ({
    subscriptionId: subscription.id,
    subscriptionExpirationDateTime: "2026-12-10T08:00:00.000Z",
    lifecycleEvent,
    clientState: "lifecycle-secret",
    tenantId,
  });

  it.effect("posts missed to the lifecycle route and keeps the subscription", () =>
    Effect.gen(function* () {
      const { m365, ben, subscribe } = yield* tenant;

      const subscription = yield* subscribe(ben, "lifecycle-secret");
      yield* m365.sendLifecycleNotification(ben.objectId, "missed", "10 seconds");
      const early = yield* m365.takeDueNotifications;
      yield* TestClock.adjust("10 seconds");
      const posts = yield* m365.takeDueNotifications;

      assert.deepStrictEqual(early, []);
      assert.deepStrictEqual(
        posts.map((post) => post.route),
        ["lifecycle"],
      );
      assert.deepStrictEqual(yield* lifecycleIn(posts), [lifecycleOf(subscription, "missed")]);
      assert.deepStrictEqual(yield* m365.subscriptionsOf(ben.objectId), [subscription]);
    }).pipe(inTenant),
  );

  it.effect("removes the subscription with subscriptionRemoved", () =>
    Effect.gen(function* () {
      const { m365, subscriptions, ben, subscribe, meeting } = yield* tenant;

      const subscription = yield* subscribe(ben, "lifecycle-secret");
      yield* m365.sendLifecycleNotification(ben.objectId, "subscription_removed");
      const notices = yield* lifecycleIn(yield* m365.takeDueNotifications);
      yield* meeting;
      const afterRemoval = yield* m365.takeDueNotifications;
      const renewal = yield* Effect.flip(subscriptions.renew(subscription.id, at("08:00", 11)));

      assert.deepStrictEqual(notices, [lifecycleOf(subscription, "subscriptionRemoved")]);
      assert.deepStrictEqual(afterRemoval, []);
      assert.strictEqual(renewal._tag, "SubscriptionGoneError");
    }).pipe(inTenant),
  );

  it.effect("holds Change notifications after reauthorizationRequired until reauthorized", () =>
    Effect.gen(function* () {
      const { m365, subscriptions, ben, subscribe, meeting } = yield* tenant;

      const subscription = yield* subscribe(ben, "lifecycle-secret");
      yield* m365.sendLifecycleNotification(ben.objectId, "reauthorization_required");
      const notices = yield* lifecycleIn(yield* m365.takeDueNotifications);
      const created = yield* meeting;
      const whileWaiting = yield* m365.takeDueNotifications;
      yield* subscriptions.reauthorize(subscription.id);
      yield* m365.move(created.iCalUId, { startsAt: at("11:00") });
      const afterReauthorizing = yield* changesIn(yield* m365.takeDueNotifications);

      assert.deepStrictEqual(notices, [lifecycleOf(subscription, "reauthorizationRequired")]);
      assert.deepStrictEqual(whileWaiting, []);
      assert.strictEqual(afterReauthorizing.length, 1);
    }).pipe(inTenant),
  );

  it.effect("sends nothing for a silently expired subscription", () =>
    Effect.gen(function* () {
      const { m365, ben, subscribe, meeting } = yield* tenant;

      yield* subscribe(ben);
      yield* m365.expireSubscription(ben.objectId);
      yield* meeting;

      assert.deepStrictEqual(yield* m365.takeDueNotifications, []);
      assert.deepStrictEqual(yield* m365.subscriptionsOf(ben.objectId), []);
    }).pipe(inTenant),
  );
});
