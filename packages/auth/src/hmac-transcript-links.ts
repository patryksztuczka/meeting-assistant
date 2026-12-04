import { TranscriptLinkInvalidError, TranscriptLinks } from "@meeting-assistant/core/transcripts";
import type { TranscriptLinkRequest } from "@meeting-assistant/core/transcripts";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import { TranscriptFormat } from "@meeting-assistant/domain/transcripts/transcript";
import {
  Config,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Result,
  Schema,
} from "effect";
import { Base64Url } from "effect/encoding";

export interface HmacTranscriptLinksOptions {
  readonly secret: Redacted.Redacted<string>;
  readonly baseUrl: Option.Option<URL>;
}

const DOWNLOAD_PATH = "/api/transcripts/download";

const LINK_LIFETIME = Duration.minutes(15);

const HMAC = { name: "HMAC", hash: "SHA-256" };

const LinkClaims = Schema.Struct({
  userId: UserId,
  meetingId: MeetingId,
  format: TranscriptFormat,
  expiresAt: Schema.DateTimeUtcFromString,
});

const encodeClaims = Schema.encodeEffect(Schema.fromJsonString(LinkClaims));

const decodeClaims = Schema.decodeEffect(Schema.fromJsonString(LinkClaims));

const bytesOf = (text: string) => new TextEncoder().encode(text);

const invalid = (reason: TranscriptLinkInvalidError["reason"]) =>
  new TranscriptLinkInvalidError({ reason });

const importKey = (secret: Uint8Array<ArrayBuffer>) =>
  Effect.promise(() => crypto.subtle.importKey("raw", secret, HMAC, false, ["sign", "verify"]));

const RANDOM_SECRET_BYTES = 32;

const layerWithKey = (key: CryptoKey, baseUrl: Option.Option<URL>) =>
  Layer.succeed(TranscriptLinks, {
    sign: Effect.fn("HmacTranscriptLinks.sign")(function* (request: TranscriptLinkRequest) {
      const expiresAt = DateTime.addDuration(yield* DateTime.now, LINK_LIFETIME);

      const payload = Base64Url.encode(
        yield* Effect.orDie(encodeClaims({ ...request, expiresAt })),
      );

      const signature = yield* Effect.promise(() =>
        crypto.subtle.sign(HMAC, key, bytesOf(payload)),
      );

      const path = `${DOWNLOAD_PATH}?token=${payload}.${Base64Url.encode(new Uint8Array(signature))}`;

      return {
        url: Option.match(baseUrl, {
          onNone: () => path,
          onSome: (base) => new URL(path, base).href,
        }),
        expiresAt,
      };
    }),
    verify: Effect.fn("HmacTranscriptLinks.verify")(function* (token: string) {
      const [payload = "", signature = "", ...rest] = token.split(".");
      const signatureBytes = Base64Url.decode(signature);

      if (
        payload === "" ||
        signature === "" ||
        rest.length > 0 ||
        Result.isFailure(signatureBytes)
      ) {
        return yield* invalid("malformed");
      }

      const signed = yield* Effect.promise(() =>
        crypto.subtle.verify(HMAC, key, new Uint8Array(signatureBytes.success), bytesOf(payload)),
      );

      if (!signed) {
        return yield* invalid("bad_signature");
      }

      const json = Base64Url.decodeString(payload);

      if (Result.isFailure(json)) {
        return yield* invalid("malformed");
      }

      const claims = yield* decodeClaims(json.success).pipe(
        Effect.mapError(() => invalid("malformed")),
      );

      if (DateTime.isGreaterThanOrEqualTo(yield* DateTime.now, claims.expiresAt)) {
        return yield* invalid("expired");
      }

      return claims;
    }),
  });

const layer = (options: HmacTranscriptLinksOptions) =>
  Layer.unwrap(
    Effect.map(importKey(bytesOf(Redacted.value(options.secret))), (key) =>
      layerWithKey(key, options.baseUrl),
    ),
  );

const layerConfig = Layer.unwrap(
  Effect.gen(function* () {
    const secret = yield* Config.Redacted("TRANSCRIPT_LINK_SECRET").pipe(Config.option);
    const baseUrl = yield* Config.URL("AUTH_BASE_URL").pipe(Config.option);

    if (Option.isSome(secret)) {
      return layer({ secret: secret.value, baseUrl });
    }

    yield* Effect.logWarning(
      "TRANSCRIPT_LINK_SECRET is not set; Transcript download links work only on this instance until it restarts",
    );

    const randomSecret = yield* Effect.sync(() =>
      crypto.getRandomValues(new Uint8Array(RANDOM_SECRET_BYTES)),
    );

    return layerWithKey(yield* importKey(randomSecret), baseUrl);
  }),
);

export const HmacTranscriptLinks = { layer, layerConfig };
