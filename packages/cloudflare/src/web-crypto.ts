// @effect-diagnostics unstableApiUsage:off -- workerd has no Node crypto module the platform-node layer could use, so the Worker builds Effect's Crypto (defaults.random) over Web Crypto, and tsconfig.base.json does not list effect/Crypto in allowedUnstableApis yet.
import { Crypto, Effect, Layer } from "effect";

const RANDOM_BYTES_PER_CALL = 65_536;

const randomBytes = (size: number) => {
  const bytes = new Uint8Array(size);

  for (let offset = 0; offset < size; offset += RANDOM_BYTES_PER_CALL) {
    crypto.getRandomValues(bytes.subarray(offset, offset + RANDOM_BYTES_PER_CALL));
  }

  return bytes;
};

const digest = (algorithm: Crypto.DigestAlgorithm, data: Uint8Array) =>
  Effect.promise(() => crypto.subtle.digest(algorithm, new Uint8Array(data))).pipe(
    Effect.map((buffer) => new Uint8Array(buffer)),
  );

const layer = Layer.succeed(Crypto.Crypto, Crypto.make({ randomBytes, digest }));

export const WebCrypto = { layer };
