import { HttpApiMiddleware } from "effect/http-api";

import { InvalidRequestError } from "./request-validation.errors.ts";

export class RequestValidation extends HttpApiMiddleware.Service<RequestValidation>()(
  "meeting-assistant/domain/system/RequestValidation",
  { error: InvalidRequestError },
) {}
