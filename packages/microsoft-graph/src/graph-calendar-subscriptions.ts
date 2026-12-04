import {
  CalendarSubscriptionError,
  CalendarSubscriptions,
  SubscriptionGoneError,
  SubscriptionId,
} from "@meeting-assistant/core/calendar";
import type { GraphSubscription } from "@meeting-assistant/core/calendar";
import type { EntraObjectId } from "@meeting-assistant/core/organization";
import {
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Redacted,
  Ref,
  Schema,
} from "effect";
import { HttpClientRequest } from "effect/http";

import { GraphClient, graphUrl } from "./graph-client.ts";
import type { GraphError } from "./graph-client.ts";
import { instantOf } from "./graph-event.ts";
import { decodeReply } from "./graph-http.ts";
import { GraphResponseError } from "./graph.errors.ts";
import { MicrosoftApp } from "./microsoft-app.ts";

export const NOTIFICATIONS_PATH = "/api/graph/notifications";

export const LIFECYCLE_PATH = "/api/graph/lifecycle";

const CHANGE_TYPES = "created,updated,deleted";

const RENEW_AND_REAUTHORIZE_GAP = Duration.minutes(10);

const SubscriptionReply = Schema.Struct({
  id: SubscriptionId,
  expirationDateTime: Schema.String,
});

const ListedSubscription = Schema.Struct({
  id: SubscriptionId,
  resource: Schema.optional(Schema.NullOr(Schema.String)),
});

type Operation = CalendarSubscriptionError["operation"];

type Upkeep = "renew" | "reauthorize";

const subscriptionError = (operation: Operation) => (error: GraphError) =>
  new CalendarSubscriptionError({
    operation,
    retryable: Predicate.isTagged(error, "GraphRequestError") && error.retryable,
    cause: error,
  });

const isGone = (error: GraphError) =>
  Predicate.isTagged(error, "GraphRequestError") && error.status === 404;

const isConflict = (error: GraphError) =>
  Predicate.isTagged(error, "GraphRequestError") && error.status === 409;

const resourceOf = (mailbox: EntraObjectId) => `users/${mailbox}/events`;

const sameResource = (listed: string | null | undefined, wanted: string) =>
  (listed ?? "").replace(/^\/+/, "").toLowerCase() === wanted.toLowerCase();

const layer = Layer.effect(
  CalendarSubscriptions,
  Effect.gen(function* () {
    const app = yield* MicrosoftApp;
    const graph = yield* GraphClient;

    const lastUpkeep = yield* Ref.make(
      new Map<SubscriptionId, { kind: Upkeep; at: DateTime.Utc }>(),
    );

    const subscriptionUrl = (id: SubscriptionId) =>
      graphUrl(`subscriptions/${encodeURIComponent(id)}`);

    const graphSubscriptionOf = (target: string) => (effect: Effect.Effect<unknown, GraphError>) =>
      effect.pipe(
        decodeReply(SubscriptionReply, target),
        Effect.flatMap(({ id, expirationDateTime }) =>
          Effect.fromOption(instantOf(expirationDateTime)).pipe(
            Effect.map((expiresAt): GraphSubscription => ({ id, expiresAt })),
            Effect.mapError((cause) => new GraphResponseError({ target, cause })),
          ),
        ),
      );

    const recentlyDid = (id: SubscriptionId, kind: Upkeep) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const last = (yield* Ref.get(lastUpkeep)).get(id);

        return (
          last !== undefined &&
          last.kind === kind &&
          DateTime.isLessThan(now, DateTime.addDuration(last.at, RENEW_AND_REAUTHORIZE_GAP))
        );
      });

    const remember = (id: SubscriptionId, kind: Upkeep) =>
      Effect.flatMap(DateTime.now, (at) =>
        Ref.update(lastUpkeep, (all) => new Map(all).set(id, { kind, at })),
      );

    const removeFor = (resource: string) =>
      Effect.gen(function* () {
        const listed = yield* graph.list(HttpClientRequest.get(graphUrl("subscriptions"))).pipe(
          Effect.map(({ items }) => items),
          decodeReply(Schema.Array(ListedSubscription), "GET subscriptions"),
        );

        yield* Effect.forEach(
          listed.filter((subscription) => sameResource(subscription.resource, resource)),
          (subscription) => graph.send(HttpClientRequest.delete(subscriptionUrl(subscription.id))),
          { discard: true },
        );
      });

    const create = Effect.fn("GraphCalendarSubscriptions.create")(function* (
      mailbox: EntraObjectId,
      clientState: Redacted.Redacted<string>,
      expiresAt: DateTime.Utc,
    ) {
      const origin = yield* Effect.fromOption(app.notificationOrigin).pipe(
        Effect.mapError(
          (cause) =>
            new CalendarSubscriptionError({ operation: "create", retryable: false, cause }),
        ),
      );

      const resource = resourceOf(mailbox);

      const request = HttpClientRequest.post(graphUrl("subscriptions")).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          changeType: CHANGE_TYPES,
          notificationUrl: new URL(NOTIFICATIONS_PATH, origin).href,
          lifecycleNotificationUrl: new URL(LIFECYCLE_PATH, origin).href,
          resource,
          expirationDateTime: DateTime.formatIso(expiresAt),
          clientState: Redacted.value(clientState),
        }),
      );

      const send = graph.send(request).pipe(graphSubscriptionOf("POST subscriptions"));

      return yield* send.pipe(
        Effect.catchIf(isConflict, () => Effect.andThen(removeFor(resource), send)),
        Effect.mapError(subscriptionError("create")),
      );
    });

    const renew = Effect.fn("GraphCalendarSubscriptions.renew")(function* (
      id: SubscriptionId,
      expiresAt: DateTime.Utc,
    ) {
      const reauthorizedLately = yield* recentlyDid(id, "reauthorize");

      const request = reauthorizedLately
        ? HttpClientRequest.get(subscriptionUrl(id))
        : HttpClientRequest.patch(subscriptionUrl(id)).pipe(
            HttpClientRequest.bodyJsonUnsafe({ expirationDateTime: DateTime.formatIso(expiresAt) }),
          );

      const subscription = yield* graph.send(request).pipe(
        graphSubscriptionOf(`${request.method} subscription`),
        Effect.mapError((error) =>
          isGone(error)
            ? new SubscriptionGoneError({ subscriptionId: id })
            : subscriptionError("renew")(error),
        ),
      );

      if (!reauthorizedLately) yield* remember(id, "renew");

      return subscription;
    });

    const reauthorize = Effect.fn("GraphCalendarSubscriptions.reauthorize")(function* (
      id: SubscriptionId,
    ) {
      if (yield* recentlyDid(id, "renew")) return;

      yield* graph
        .send(HttpClientRequest.post(`${subscriptionUrl(id)}/reauthorize`))
        .pipe(
          Effect.mapError((error) =>
            isGone(error)
              ? new SubscriptionGoneError({ subscriptionId: id })
              : subscriptionError("reauthorize")(error),
          ),
        );

      yield* remember(id, "reauthorize");
    });

    const remove = Effect.fn("GraphCalendarSubscriptions.remove")(function* (id: SubscriptionId) {
      yield* graph.send(HttpClientRequest.delete(subscriptionUrl(id))).pipe(
        Effect.catchIf(isGone, () => Effect.void),
        Effect.mapError(subscriptionError("remove")),
      );
    });

    return CalendarSubscriptions.of({
      enabled: Option.isSome(app.notificationOrigin),
      create,
      renew,
      reauthorize,
      remove,
    });
  }),
).pipe(Layer.provide(GraphClient.layer));

export const GraphCalendarSubscriptions = { layer };
