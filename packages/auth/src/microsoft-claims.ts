import { Option, Result, Schema } from "effect";

import { SignInRefusedError } from "./sign-in.errors.ts";
import type { SignInRefusalCode } from "./sign-in.errors.ts";

const IdTokenClaims = Schema.Struct({
  tid: Schema.optional(Schema.String),
  iss: Schema.optional(Schema.String),
  oid: Schema.optional(Schema.String),
  acct: Schema.optional(Schema.Finite),
});

export const OAuthProviderId = Schema.String.pipe(Schema.brand("OAuthProviderId"));

export const SignInSource = Schema.Struct({
  method: Schema.String,
  oauth: Schema.optional(
    Schema.Struct({
      providerId: OAuthProviderId,
      profile: Schema.optional(IdTokenClaims),
    }),
  ),
});

export type SignInSource = typeof SignInSource.Type;

export interface SignInPolicy {
  readonly tenantId: Option.Option<string>;
  readonly trustedMethods: ReadonlyArray<string>;
}

const MICROSOFT = "microsoft";

const MEMBER = 0;

const issuerOf = (tenantId: string) => `https://login.microsoftonline.com/${tenantId}/v2.0`;

const refuse = (code: SignInRefusalCode) => Result.fail(new SignInRefusedError({ code }));

const isConfiguredTenant = (configured: Option.Option<string>, claims: typeof IdTokenClaims.Type) =>
  Option.exists(
    Option.map(configured, (tenantId) => tenantId.toLowerCase()),
    (tenantId) => claims.tid === tenantId && claims.iss === issuerOf(tenantId),
  );

export const checkSignIn = (
  source: SignInSource,
  policy: SignInPolicy,
): Result.Result<void, SignInRefusedError> => {
  if (source.method !== "oauth") {
    return policy.trustedMethods.includes(source.method)
      ? Result.void
      : refuse("sign_in_method_not_allowed");
  }

  if (source.oauth?.providerId !== MICROSOFT) return refuse("sign_in_method_not_allowed");

  const claims = source.oauth.profile ?? {};

  if (!isConfiguredTenant(policy.tenantId, claims)) return refuse("wrong_tenant");

  if (claims.acct !== MEMBER) return refuse("entra_guest");

  if (claims.oid === undefined || claims.oid === "") return refuse("missing_claims");

  return Result.void;
};
