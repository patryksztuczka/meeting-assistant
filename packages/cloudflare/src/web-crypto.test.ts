// @effect-diagnostics unstableApiUsage:off -- the layer under test provides Effect's Crypto (defaults.random), and tsconfig.base.json does not list effect/Crypto in allowedUnstableApis yet.
import { assert, describe, it } from "@effect/vitest";
import { Crypto, Effect } from "effect";
import { Hex } from "effect/encoding";

import { WebCrypto } from "./web-crypto.ts";

describe("WebCrypto", () => {
  it.effect("hashes with SHA-256 and draws fresh random bytes", () =>
    Effect.gen(function* () {
      const crypto = yield* Crypto.Crypto;
      const hash = yield* crypto.digest("SHA-256", new TextEncoder().encode("abc"));
      const first = yield* crypto.randomBytes(32);
      const second = yield* crypto.randomBytes(32);

      assert.strictEqual(
        Hex.encode(hash),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      );
      assert.strictEqual(first.length, 32);
      assert.notStrictEqual(Hex.encode(first), Hex.encode(second));
    }).pipe(Effect.provide(WebCrypto.layer)),
  );
});
