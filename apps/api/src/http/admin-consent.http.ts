import { ConnectionService } from "@meeting-assistant/core/organization";
import { ADMIN_CONSENT_PATH } from "@meeting-assistant/microsoft-graph";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

const RESULT_PAGE = "/admin-consent";

const AdminConsentQuery = Schema.Struct({
  state: Schema.OptionFromOptional(Schema.String),
  tenant: Schema.OptionFromOptional(Schema.String),
  error: Schema.OptionFromOptional(Schema.String),
});

const resultPage = (result: string) =>
  HttpServerResponse.redirect(`${RESULT_PAGE}?result=${result}`, {
    status: 303,
    headers: { "cache-control": "no-store" },
  });

export const AdminConsentHttpLayer = Layer.unwrap(
  Effect.gen(function* () {
    const connections = yield* ConnectionService;

    return HttpRouter.add(
      "GET",
      ADMIN_CONSENT_PATH,
      HttpServerRequest.schemaSearchParams(AdminConsentQuery).pipe(
        Effect.flatMap(connections.completeConnection),
        Effect.map(resultPage),
        Effect.catchTag("SchemaError", () => Effect.succeed(resultPage("invalid"))),
      ),
    );
  }),
);
