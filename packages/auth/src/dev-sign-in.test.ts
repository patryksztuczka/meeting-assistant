import { assert, describe, it } from "@effect/vitest";
import { Option, Result } from "effect";

import { checkDevSignIn } from "./dev-sign-in.ts";

const verdict = (appEnv: string, baseUrl: Option.Option<string>) =>
  Result.match(checkDevSignIn({ appEnv, baseUrl: Option.map(baseUrl, (url) => new URL(url)) }), {
    onSuccess: () => "allowed",
    onFailure: (error) => error.reason,
  });

describe("checkDevSignIn", () => {
  it("allows it in development on a local origin", () => {
    assert.strictEqual(verdict("development", Option.some("http://localhost:20300")), "allowed");
    assert.strictEqual(verdict("development", Option.some("http://127.0.0.1:5173")), "allowed");
    assert.strictEqual(verdict("development", Option.some("http://[::1]:5173")), "allowed");
  });

  it("allows it in development without a base URL", () => {
    assert.strictEqual(verdict("development", Option.none()), "allowed");
  });

  it("refuses it in production", () => {
    assert.strictEqual(
      verdict("production", Option.some("http://localhost:20300")),
      'APP_ENV is "production"',
    );
  });

  it("refuses it on a public origin, whatever APP_ENV says", () => {
    assert.strictEqual(
      verdict("development", Option.some("https://notes.example.com")),
      "AUTH_BASE_URL https://notes.example.com is not a local origin",
    );
  });

  it("refuses a host that only starts like localhost", () => {
    assert.strictEqual(
      verdict("development", Option.some("http://localhost.example.com")),
      "AUTH_BASE_URL http://localhost.example.com is not a local origin",
    );
  });
});
