import { Schema } from "effect";

export const SignInRefusalCode = Schema.Literals([
  "sign_in_method_not_allowed",
  "wrong_tenant",
  "entra_guest",
  "missing_claims",
]);

export type SignInRefusalCode = typeof SignInRefusalCode.Type;

export class SignInRefusedError extends Schema.TaggedError<
  SignInRefusedError,
  { readonly brand: unique symbol }
>()("SignInRefusedError", { code: SignInRefusalCode }) {
  override get message(): string {
    return `sign-in refused: ${this.code}`;
  }
}

export class DevSignInNotAllowedError extends Schema.TaggedError<
  DevSignInNotAllowedError,
  { readonly brand: unique symbol }
>()("DevSignInNotAllowedError", { reason: Schema.String }) {
  override get message(): string {
    return `DEV_SIGN_IN is on, but ${this.reason}; unset DEV_SIGN_IN outside local development`;
  }
}
