import { GraphEventId, SubscriptionId } from "@meeting-assistant/core/calendar";
import type {
  ChangeNotice,
  LifecycleEvent,
  LifecycleNotice,
} from "@meeting-assistant/core/calendar";
import { Effect, Option, Redacted, Schema } from "effect";
import { HttpServerResponse } from "effect/http";

import { GraphNotificationError } from "./graph.errors.ts";

const CLIENT_STATE_MAX_LENGTH = 128;

const ClientState = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(CLIENT_STATE_MAX_LENGTH),
);

const ChangeItem = Schema.Struct({
  subscriptionId: SubscriptionId,
  clientState: ClientState,
  resourceData: Schema.optional(
    Schema.NullOr(Schema.Struct({ id: Schema.optional(Schema.NullOr(GraphEventId)) })),
  ),
});

const lifecycleEvents = {
  missed: "missed",
  subscriptionRemoved: "subscription_removed",
  reauthorizationRequired: "reauthorization_required",
} as const satisfies Readonly<Record<string, LifecycleEvent>>;

const LifecycleItem = Schema.Struct({
  subscriptionId: SubscriptionId,
  clientState: ClientState,
  lifecycleEvent: Schema.Literals(["missed", "subscriptionRemoved", "reauthorizationRequired"]),
});

const collectionOf = <A>(item: Schema.ConstraintCodec<A, unknown>) =>
  Schema.fromJsonString(
    Schema.Struct({ value: Schema.Array(Schema.Union([item, Schema.Unknown])) }),
  );

const ChangeCollection = collectionOf(ChangeItem);

const LifecycleCollection = collectionOf(LifecycleItem);

const isChangeItem = Schema.is(ChangeItem);

const isLifecycleItem = Schema.is(LifecycleItem);

const decodeBody =
  <A>(schema: Schema.ConstraintCodec<A, string>) =>
  (body: string) =>
    Schema.decodeEffect(schema)(body).pipe(
      Effect.mapError((cause) => new GraphNotificationError({ cause })),
    );

export const validationTokenOf = (request: { readonly url: string }): Option.Option<string> =>
  Option.fromNullishOr(
    new URL(request.url, "http://localhost").searchParams.get("validationToken"),
  );

export const validationResponse = (token: string) =>
  HttpServerResponse.text(token, { contentType: "text/plain" });

export const decodeChangeNotifications = (
  body: string,
): Effect.Effect<ReadonlyArray<ChangeNotice>, GraphNotificationError> =>
  decodeBody(ChangeCollection)(body).pipe(
    Effect.map(({ value }) =>
      value.flatMap((item) =>
        isChangeItem(item)
          ? [
              {
                subscriptionId: item.subscriptionId,
                clientState: Redacted.make(item.clientState),
                eventId: Option.fromNullishOr(item.resourceData?.id),
              },
            ]
          : [],
      ),
    ),
  );

export const decodeLifecycleNotifications = (
  body: string,
): Effect.Effect<ReadonlyArray<LifecycleNotice>, GraphNotificationError> =>
  decodeBody(LifecycleCollection)(body).pipe(
    Effect.map(({ value }) =>
      value.flatMap((item) =>
        isLifecycleItem(item)
          ? [
              {
                subscriptionId: item.subscriptionId,
                clientState: Redacted.make(item.clientState),
                event: lifecycleEvents[item.lifecycleEvent],
              },
            ]
          : [],
      ),
    ),
  );
