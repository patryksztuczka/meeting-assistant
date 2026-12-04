import { CalendarSyncService } from "@meeting-assistant/core/calendar";
import type { ChangeNotice, LifecycleNotice } from "@meeting-assistant/core/calendar";
import {
  LIFECYCLE_PATH,
  NOTIFICATIONS_PATH,
  decodeChangeNotifications,
  decodeLifecycleNotifications,
  validationResponse,
  validationTokenOf,
} from "@meeting-assistant/microsoft-graph";
import type { GraphNotificationError } from "@meeting-assistant/microsoft-graph";
import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

const notificationRoute = <Notice>(
  decode: (body: string) => Effect.Effect<ReadonlyArray<Notice>, GraphNotificationError>,
  accept: (notices: ReadonlyArray<Notice>) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const validationToken = validationTokenOf(request);

    if (Option.isSome(validationToken)) {
      return validationResponse(validationToken.value);
    }

    const notices = yield* decode(yield* request.text);

    yield* accept(notices);

    return HttpServerResponse.empty({ status: 202 });
  }).pipe(
    Effect.catchTag("GraphNotificationError", (error) =>
      Effect.as(
        Effect.logWarning("Graph notification body not understood", error),
        HttpServerResponse.empty({ status: 400 }),
      ),
    ),
  );

export const GraphNotificationsHttpLayer = Layer.unwrap(
  Effect.gen(function* () {
    const sync = yield* CalendarSyncService;

    return Layer.mergeAll(
      HttpRouter.add(
        "POST",
        NOTIFICATIONS_PATH,
        notificationRoute<ChangeNotice>(decodeChangeNotifications, sync.acceptNotifications),
      ),
      HttpRouter.add(
        "POST",
        LIFECYCLE_PATH,
        notificationRoute<LifecycleNotice>(decodeLifecycleNotifications, sync.acceptLifecycle),
      ),
    );
  }),
);
