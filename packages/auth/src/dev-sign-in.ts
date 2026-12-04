import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { Option, Result, Schema } from "effect";

import { DevSignInNotAllowedError } from "./sign-in.errors.ts";

export const DEV_SIGN_IN_METHOD = "dev-sign-in";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const checkDevSignIn = (environment: {
  readonly appEnv: string;
  readonly baseUrl: Option.Option<URL>;
}): Result.Result<void, DevSignInNotAllowedError> => {
  if (environment.appEnv !== "development") {
    return Result.fail(
      new DevSignInNotAllowedError({ reason: `APP_ENV is "${environment.appEnv}"` }),
    );
  }

  return Option.match(
    Option.filter(environment.baseUrl, (url) => !LOOPBACK_HOSTS.has(url.hostname)),
    {
      onNone: () => Result.void,
      onSome: (url) =>
        Result.fail(
          new DevSignInNotAllowedError({
            reason: `AUTH_BASE_URL ${url.origin} is not a local origin`,
          }),
        ),
    },
  );
};

const DevSignInBody = Schema.Struct({
  email: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  oauth_query: Schema.optional(Schema.String),
});

export const devSignIn = () =>
  ({
    id: "dev-sign-in",
    endpoints: {
      devSignIn: createAuthEndpoint(
        "/dev/sign-in",
        { method: "POST", body: Schema.toStandardSchemaV1(DevSignInBody) },
        async (ctx) => {
          const email = ctx.body.email.toLowerCase();
          const existing = await ctx.context.internalAdapter.findUserByEmail(email);

          const user =
            existing?.user ??
            (await ctx.context.internalAdapter.createUser(
              { email, name: ctx.body.name, emailVerified: true },
              { method: DEV_SIGN_IN_METHOD },
            ));

          const session = await ctx.context.internalAdapter.createSession(user.id);

          await setSessionCookie(ctx, { session, user });

          return ctx.json({ user: { id: user.id, email: user.email, name: user.name } });
        },
      ),
    },
  }) satisfies BetterAuthPlugin;
