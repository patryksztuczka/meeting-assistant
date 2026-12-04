import { Schema } from "effect";

export class GraphRequestError extends Schema.TaggedError<
  GraphRequestError,
  { readonly brand: unique symbol }
>()("GraphRequestError", {
  target: Schema.String,
  status: Schema.NullOr(Schema.Finite),
  code: Schema.NullOr(Schema.String),
  retryable: Schema.Boolean,
  cause: Schema.Defect(),
}) {}

export class GraphResponseError extends Schema.TaggedError<
  GraphResponseError,
  { readonly brand: unique symbol }
>()("GraphResponseError", { target: Schema.String, cause: Schema.Defect() }) {}

export class GraphNotificationError extends Schema.TaggedError<
  GraphNotificationError,
  { readonly brand: unique symbol }
>()("GraphNotificationError", { cause: Schema.Defect() }) {}
