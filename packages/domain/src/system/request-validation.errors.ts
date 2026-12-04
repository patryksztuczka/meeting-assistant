import { Schema } from "effect";

export class InvalidRequestError extends Schema.TaggedError<
  InvalidRequestError,
  { readonly brand: unique symbol }
>()("InvalidRequestError", { message: Schema.String }, { httpApiStatus: 400 }) {}
