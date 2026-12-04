import { RequestValidation } from "@meeting-assistant/domain/system/request-validation";
import { InvalidRequestError } from "@meeting-assistant/domain/system/request-validation.errors";
import { Effect } from "effect";
import { HttpApiMiddleware } from "effect/http-api";
import type { HttpApiError } from "effect/http-api";

const REQUEST_PARTS: ReadonlySet<HttpApiError.HttpApiSchemaError["kind"]> = new Set([
  "Params",
  "Headers",
  "Query",
  "Payload",
]);

export const RequestValidationHttpLayer = HttpApiMiddleware.layerSchemaErrorTransform(
  RequestValidation,
  (error) =>
    REQUEST_PARTS.has(error.kind)
      ? Effect.fail(new InvalidRequestError({ message: error.cause.message }))
      : Effect.fail(error),
);
