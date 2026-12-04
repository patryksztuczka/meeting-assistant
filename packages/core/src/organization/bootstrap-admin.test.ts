import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import { isBootstrapAdmin } from "./bootstrap-admin.ts";

describe("isBootstrapAdmin", () => {
  it("matches the configured email, ignoring case and surrounding spaces", () => {
    assert.isTrue(isBootstrapAdmin(Option.some(" Ana@Contoso.com "), ["ana@contoso.com"]));
  });

  it("matches any of the addresses", () => {
    assert.isTrue(
      isBootstrapAdmin(Option.some("ana@contoso.com"), [
        "ana.smith@contoso.com",
        "ANA@contoso.com",
      ]),
    );
  });

  it("does not match another address", () => {
    assert.isFalse(isBootstrapAdmin(Option.some("ana@contoso.com"), ["ben@contoso.com"]));
  });

  it("matches nobody when no email is configured or it is blank", () => {
    assert.isFalse(isBootstrapAdmin(Option.none(), ["ana@contoso.com"]));
    assert.isFalse(isBootstrapAdmin(Option.some("  "), ["", "  "]));
  });
});
