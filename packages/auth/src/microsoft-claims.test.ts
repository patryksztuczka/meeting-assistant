import { assert, describe, it } from "@effect/vitest";
import { Option, Result } from "effect";

import { checkSignIn, OAuthProviderId } from "./microsoft-claims.ts";
import type { SignInPolicy, SignInSource } from "./microsoft-claims.ts";

const TENANT = "0b7e1d2c-3a4f-4b5c-8d6e-7f8091a2b3c4";

const OTHER_TENANT = "9c1f6a2e-5d4b-4e3a-9f8e-1a2b3c4d5e6f";

const policy: SignInPolicy = { tenantId: Option.some(TENANT), trustedMethods: ["directory"] };

const member = {
  tid: TENANT,
  iss: `https://login.microsoftonline.com/${TENANT}/v2.0`,
  oid: "5f0c8a3e-1b2d-4c6e-8f7a-9b0c1d2e3f4a",
  acct: 0,
  email: "ana@contoso.example",
};

const microsoft = (profile: NonNullable<SignInSource["oauth"]>["profile"]): SignInSource => ({
  method: "oauth",
  oauth: { providerId: OAuthProviderId.make("microsoft"), profile },
});

const refusal = (source: SignInSource, against: SignInPolicy = policy) =>
  Result.match(checkSignIn(source, against), {
    onSuccess: () => "allowed",
    onFailure: (error) => error.code,
  });

describe("checkSignIn", () => {
  it("lets a Member of the configured tenant in", () => {
    assert.strictEqual(refusal(microsoft(member)), "allowed");
  });

  it("matches the tenant id whatever its case in the configuration", () => {
    assert.strictEqual(
      refusal(microsoft(member), { ...policy, tenantId: Option.some(TENANT.toUpperCase()) }),
      "allowed",
    );
  });

  it("refuses an account from another tenant", () => {
    assert.strictEqual(
      refusal(
        microsoft({
          ...member,
          tid: OTHER_TENANT,
          iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0`,
        }),
      ),
      "wrong_tenant",
    );
  });

  it("refuses a token whose issuer names another tenant", () => {
    assert.strictEqual(
      refusal(
        microsoft({ ...member, iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0` }),
      ),
      "wrong_tenant",
    );
  });

  it("refuses a token from an issuer outside Microsoft's v2.0 endpoint", () => {
    assert.strictEqual(
      refusal(microsoft({ ...member, iss: `https://sts.windows.net/${TENANT}/` })),
      "wrong_tenant",
    );
  });

  it("refuses every Microsoft account when no tenant is configured", () => {
    assert.strictEqual(
      refusal(microsoft(member), { ...policy, tenantId: Option.none() }),
      "wrong_tenant",
    );
  });

  it("refuses an Entra guest of the tenant", () => {
    assert.strictEqual(refusal(microsoft({ ...member, acct: 1 })), "entra_guest");
  });

  it("treats a token without acct as a guest", () => {
    const { acct: _acct, ...withoutAcct } = member;

    assert.strictEqual(refusal(microsoft(withoutAcct)), "entra_guest");
  });

  it("refuses a token without an object id", () => {
    assert.strictEqual(refusal(microsoft({ ...member, oid: "" })), "missing_claims");
  });

  it("refuses when better-auth passes no claims", () => {
    assert.strictEqual(refusal(microsoft(undefined)), "wrong_tenant");
  });

  it("refuses another OAuth provider", () => {
    assert.strictEqual(
      refusal({
        method: "oauth",
        oauth: { providerId: OAuthProviderId.make("github"), profile: member },
      }),
      "sign_in_method_not_allowed",
    );
  });

  it("refuses email and password", () => {
    assert.strictEqual(refusal({ method: "email-password" }), "sign_in_method_not_allowed");
  });

  it("lets a trusted method such as Directory sync create a User", () => {
    assert.strictEqual(refusal({ method: "directory" }), "allowed");
  });
});
