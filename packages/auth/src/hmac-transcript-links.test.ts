import { assert, describe, it } from "@effect/vitest";
import { TranscriptLinks } from "@meeting-assistant/core/transcripts";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import { DateTime, Duration, Effect, Option, Redacted } from "effect";
import { TestClock } from "effect/testing";

import { HmacTranscriptLinks } from "./hmac-transcript-links.ts";

const request = {
  userId: UserId.make("user-alice"),
  meetingId: MeetingId.make("0b7e1d2c-3a4f-4b5c-8d6e-7f8091a2b3c4"),
  format: "md" as const,
};

const Links = HmacTranscriptLinks.layer({
  secret: Redacted.make("a-long-random-test-secret"),
  baseUrl: Option.some(new URL("https://notes.example.com")),
});

const OtherSecret = HmacTranscriptLinks.layer({
  secret: Redacted.make("another-secret"),
  baseUrl: Option.some(new URL("https://notes.example.com")),
});

const tokenOf = (url: string) =>
  new URL(url, "https://notes.example.com").searchParams.get("token") ?? "";

const signedToken = TranscriptLinks.use((links) => links.sign(request)).pipe(
  Effect.map(({ url }) => tokenOf(url)),
);

const verify = (token: string) => TranscriptLinks.use((links) => links.verify(token));

const flipCharacter = (token: string, index: number) =>
  `${token.slice(0, index)}${token[index] === "A" ? "B" : "A"}${token.slice(index + 1)}`;

describe("HmacTranscriptLinks", () => {
  it.effect("signs a download link that verifies to the same claims for 15 minutes", () =>
    Effect.gen(function* () {
      const link = yield* TranscriptLinks.use((links) => links.sign(request));
      const url = new URL(link.url);

      assert.strictEqual(url.origin, "https://notes.example.com");
      assert.strictEqual(url.pathname, "/api/transcripts/download");
      assert.strictEqual(DateTime.formatIso(link.expiresAt), "1970-01-01T00:15:00.000Z");

      yield* TestClock.adjust(Duration.minutes(14));

      const claims = yield* verify(tokenOf(link.url));

      assert.deepStrictEqual(
        { userId: claims.userId, meetingId: claims.meetingId, format: claims.format },
        request,
      );
      assert.isTrue(DateTime.Equivalence(claims.expiresAt, link.expiresAt));
    }).pipe(Effect.provide(Links)),
  );

  it.effect("refuses the token once it has expired", () =>
    Effect.gen(function* () {
      const token = yield* signedToken;

      yield* TestClock.adjust(Duration.minutes(15));

      const error = yield* verify(token).pipe(Effect.flip);

      assert.strictEqual(error.reason, "expired");
    }).pipe(Effect.provide(Links)),
  );

  it.effect("refuses a token whose claims were changed", () =>
    Effect.gen(function* () {
      const token = yield* signedToken;

      const error = yield* verify(flipCharacter(token, 4)).pipe(Effect.flip);

      assert.strictEqual(error.reason, "bad_signature");
    }).pipe(Effect.provide(Links)),
  );

  it.effect("refuses a token whose signature was changed", () =>
    Effect.gen(function* () {
      const token = yield* signedToken;

      const error = yield* verify(flipCharacter(token, token.length - 3)).pipe(Effect.flip);

      assert.strictEqual(error.reason, "bad_signature");
    }).pipe(Effect.provide(Links)),
  );

  it.effect("refuses a token signed with another secret", () =>
    Effect.gen(function* () {
      const token = yield* signedToken.pipe(Effect.provide(OtherSecret));

      const error = yield* verify(token).pipe(Effect.flip);

      assert.strictEqual(error.reason, "bad_signature");
    }).pipe(Effect.provide(Links)),
  );

  it.effect("refuses something that is not a token", () =>
    Effect.gen(function* () {
      const error = yield* verify("not-a-token").pipe(Effect.flip);

      assert.strictEqual(error.reason, "malformed");
    }).pipe(Effect.provide(Links)),
  );

  it.effect("links to the path alone when the api knows no base URL", () =>
    Effect.gen(function* () {
      const link = yield* TranscriptLinks.use((links) => links.sign(request));

      assert.match(link.url, /^\/api\/transcripts\/download\?token=[\w-]+\.[\w-]+$/);
    }).pipe(
      Effect.provide(
        HmacTranscriptLinks.layer({ secret: Redacted.make("secret"), baseUrl: Option.none() }),
      ),
    ),
  );
});
