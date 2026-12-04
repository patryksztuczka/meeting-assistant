import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import { notificationOriginOf } from "./microsoft-app.ts";

const url = (href: string) => Option.some(new URL(href));

describe("notificationOriginOf", () => {
  it("uses the configured origin first", () => {
    assert.deepStrictEqual(
      notificationOriginOf(url("https://hooks.example.com"), url("https://app.example.com")),
      url("https://hooks.example.com"),
    );
  });

  it("falls back to the sign-in origin when it is HTTPS", () => {
    assert.deepStrictEqual(
      notificationOriginOf(Option.none(), url("https://app.example.com")),
      url("https://app.example.com"),
    );
  });

  it("has none for a plain HTTP sign-in origin, so Graph Subscriptions stay off", () => {
    assert.isTrue(Option.isNone(notificationOriginOf(Option.none(), url("http://localhost:5173"))));
  });
});
