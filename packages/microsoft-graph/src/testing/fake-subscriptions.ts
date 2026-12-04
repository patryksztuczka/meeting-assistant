import { SubscriptionId } from "@meeting-assistant/core/calendar";
import type { GraphSubscription, LifecycleEvent } from "@meeting-assistant/core/calendar";
import type { EntraObjectId } from "@meeting-assistant/core/organization";
import { DateTime, Duration, Order } from "effect";

import type { CopyNotice } from "./fake-calendars.ts";

export interface FakeNotificationPost {
  readonly route: "notifications" | "lifecycle";
  readonly body: string;
}

export const MAX_SUBSCRIPTION_LIFETIME = Duration.minutes(10_080);

const GRAPH_LIFECYCLE_EVENTS = {
  missed: "missed",
  subscription_removed: "subscriptionRemoved",
  reauthorization_required: "reauthorizationRequired",
} as const satisfies Record<LifecycleEvent, string>;

interface Subscription {
  readonly id: SubscriptionId;
  readonly mailbox: EntraObjectId;
  readonly clientState: string;
  expiresAt: DateTime.Utc;
  removed: boolean;
  needsReauthorization: boolean;
}

interface ChangeNotificationJson {
  readonly subscriptionId: string;
  readonly subscriptionExpirationDateTime: string;
  readonly changeType: string;
  readonly resource: string;
  readonly resourceData: {
    readonly "@odata.type": string;
    readonly "@odata.id": string;
    readonly "@odata.etag": string;
    readonly id: string;
  };
  readonly clientState: string;
  readonly tenantId: string;
}

interface LifecycleNotificationJson {
  readonly subscriptionId: string;
  readonly subscriptionExpirationDateTime: string;
  readonly lifecycleEvent: string;
  readonly clientState: string;
  readonly tenantId: string;
}

interface Pending {
  readonly sequence: number;
  readonly deliverAt: DateTime.Utc;
  readonly route: FakeNotificationPost["route"];
  readonly json: ChangeNotificationJson | LifecycleNotificationJson;
}

const byDelivery = Order.combine(
  Order.mapInput(DateTime.Order, (pending: Pending) => pending.deliverAt),
  Order.mapInput(Order.Number, (pending: Pending) => pending.sequence),
);

export const fakeSubscriptions = (tenantId: string) => {
  const subscriptions = new Map<SubscriptionId, Subscription>();
  let pending: ReadonlyArray<Pending> = [];
  let counter = 0;
  let dropChanges = false;
  let changeDelay = Duration.zero;

  const next = () => {
    counter += 1;

    return counter;
  };

  const isActive = (subscription: Subscription, now: DateTime.Utc) =>
    !subscription.removed && DateTime.isLessThan(now, subscription.expiresAt);

  const activeOf = (mailbox: EntraObjectId, now: DateTime.Utc) =>
    [...subscriptions.values()].filter(
      (subscription) => subscription.mailbox === mailbox && isActive(subscription, now),
    );

  const withinLifetime = (expiresAt: DateTime.Utc, now: DateTime.Utc) =>
    DateTime.isGreaterThan(expiresAt, now) &&
    DateTime.isLessThanOrEqualTo(expiresAt, DateTime.addDuration(now, MAX_SUBSCRIPTION_LIFETIME));

  const enqueue = (
    deliverAt: DateTime.Utc,
    route: FakeNotificationPost["route"],
    json: Pending["json"],
  ) => {
    pending = [...pending, { sequence: next(), deliverAt, route, json }];
  };

  const create = (mailbox: EntraObjectId, clientState: string, expiresAt: DateTime.Utc) => {
    const id = SubscriptionId.make(
      `5b0e8f7a-0000-4000-9000-${next().toString(16).padStart(12, "0")}`,
    );

    subscriptions.set(id, {
      id,
      mailbox,
      clientState,
      expiresAt,
      removed: false,
      needsReauthorization: false,
    });

    return { id, expiresAt } satisfies GraphSubscription;
  };

  const active = (id: SubscriptionId, now: DateTime.Utc) => {
    const subscription = subscriptions.get(id);

    return subscription !== undefined && isActive(subscription, now) ? subscription : undefined;
  };

  const notifyChanges = (notices: ReadonlyArray<CopyNotice>, now: DateTime.Utc) => {
    if (dropChanges) return;

    for (const notice of notices) {
      for (const subscription of activeOf(notice.mailbox, now)) {
        if (subscription.needsReauthorization) continue;

        const resource = `Users/${notice.mailbox}/Events/${notice.id}`;

        enqueue(DateTime.addDuration(now, changeDelay), "notifications", {
          subscriptionId: subscription.id,
          subscriptionExpirationDateTime: DateTime.formatIso(subscription.expiresAt),
          changeType: notice.changeType,
          resource,
          resourceData: {
            "@odata.type": "#Microsoft.Graph.Event",
            "@odata.id": resource,
            "@odata.etag": `W/"${notice.version}"`,
            id: notice.id,
          },
          clientState: subscription.clientState,
          tenantId,
        });
      }
    }
  };

  const sendLifecycle = (
    mailbox: EntraObjectId,
    event: LifecycleEvent,
    delay: Duration.Input,
    now: DateTime.Utc,
  ): number => {
    const targets = activeOf(mailbox, now);

    for (const subscription of targets) {
      enqueue(DateTime.addDuration(now, delay), "lifecycle", {
        subscriptionId: subscription.id,
        subscriptionExpirationDateTime: DateTime.formatIso(subscription.expiresAt),
        lifecycleEvent: GRAPH_LIFECYCLE_EVENTS[event],
        clientState: subscription.clientState,
        tenantId,
      });

      if (event === "subscription_removed") subscription.removed = true;

      if (event === "reauthorization_required") subscription.needsReauthorization = true;
    }

    return targets.length;
  };

  const takeDue = (now: DateTime.Utc): ReadonlyArray<FakeNotificationPost> => {
    const due = pending
      .filter((entry) => DateTime.isLessThanOrEqualTo(entry.deliverAt, now))
      .toSorted(byDelivery);

    pending = pending.filter((entry) => DateTime.isGreaterThan(entry.deliverAt, now));

    const routes = [...new Set(due.map((entry) => entry.route))];

    return routes.map((route) => ({
      route,
      body: JSON.stringify({
        value: due.flatMap((entry) => (entry.route === route ? [entry.json] : [])),
      }),
    }));
  };

  return {
    withinLifetime,
    create,
    active,
    activeOf,
    notifyChanges,
    sendLifecycle,
    takeDue,
    expire: (mailbox: EntraObjectId, now: DateTime.Utc) => {
      for (const subscription of activeOf(mailbox, now)) subscription.removed = true;
    },
    remove: (id: SubscriptionId) => {
      const subscription = subscriptions.get(id);

      if (subscription !== undefined) subscription.removed = true;
    },
    dropChanges: (drop: boolean) => {
      dropChanges = drop;
    },
    delayChanges: (delay: Duration.Input) => {
      changeDelay = Duration.fromInputUnsafe(delay);
    },
  };
};
