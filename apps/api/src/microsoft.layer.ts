import {
  CalendarSource,
  CalendarSourceError,
  CalendarSubscriptionError,
  CalendarSubscriptions,
} from "@meeting-assistant/core/calendar";
import type { CalendarSubscriptionError as SubscriptionError } from "@meeting-assistant/core/calendar";
import {
  Directory,
  DirectoryUnavailableError,
  MicrosoftTenant,
  MicrosoftUnavailableError,
} from "@meeting-assistant/core/organization";
import type { EntraObjectId } from "@meeting-assistant/core/organization";
import {
  GraphCalendarSource,
  GraphCalendarSubscriptions,
  GraphDirectory,
  GraphMicrosoftTenant,
} from "@meeting-assistant/microsoft-graph";
import { Context, Effect, Layer, Option } from "effect";
import { FetchHttpClient } from "effect/http";

const NOT_CONFIGURED =
  "Microsoft 365 is not configured: set MICROSOFT_TENANT_ID, MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET";

export const GraphLayer = Layer.mergeAll(
  GraphCalendarSource.layer,
  GraphCalendarSubscriptions.layer,
  GraphDirectory.layer,
  GraphMicrosoftTenant.layer,
).pipe(Layer.provide(FetchHttpClient.layer));

const unreadable = (mailbox: EntraObjectId) =>
  Effect.fail(
    new CalendarSourceError({
      mailbox,
      reason: "unavailable",
      retryable: false,
      cause: NOT_CONFIGURED,
    }),
  );

const unsubscribable = (operation: SubscriptionError["operation"]) =>
  Effect.fail(
    new CalendarSubscriptionError({ operation, retryable: false, cause: NOT_CONFIGURED }),
  );

export const layerMicrosoftNotConfigured = (appOrigin: Option.Option<URL>) =>
  Layer.succeedContext(
    Context.make(
      CalendarSource,
      CalendarSource.of({
        getEvent: unreadable,
        listWindow: unreadable,
        listOccurrences: unreadable,
        readChanges: unreadable,
      }),
    ).pipe(
      Context.add(
        CalendarSubscriptions,
        CalendarSubscriptions.of({
          enabled: false,
          create: () => unsubscribable("create"),
          renew: () => unsubscribable("renew"),
          reauthorize: () => unsubscribable("reauthorize"),
          remove: () => unsubscribable("remove"),
        }),
      ),
      Context.add(
        Directory,
        Directory.of({
          listPeople: Effect.fail(new DirectoryUnavailableError({ cause: NOT_CONFIGURED })),
        }),
      ),
      Context.add(
        MicrosoftTenant,
        MicrosoftTenant.of({
          adminConsentUrl: () =>
            new URL(
              "/admin-consent?result=not_configured",
              Option.getOrElse(appOrigin, () => new URL("http://localhost")),
            ).href,
          verifyConnection: Effect.fail(new MicrosoftUnavailableError({ cause: NOT_CONFIGURED })),
        }),
      ),
    ),
  );
