import { EntraObjectId } from "@meeting-assistant/core/organization";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, isAPIError } from "better-auth/api";
import { Schema } from "effect";

export const DIRECTORY_SYNC_METHOD = "directory";

export const MICROSOFT_PROVIDER = "microsoft";

const DirectoryUser = Schema.Struct({
  objectId: EntraObjectId,
  name: Schema.NonEmptyString,
  email: Schema.NonEmptyString,
});

export type DirectoryUser = typeof DirectoryUser.Type;

const unavailable = (message: string, cause: unknown) =>
  isAPIError(cause) ? cause : new APIError("INTERNAL_SERVER_ERROR", { message, cause });

export const directoryUsers = () =>
  ({
    id: "directory-users",
    endpoints: {
      ensureDirectoryUser: createAuthEndpoint.serverOnly(
        { method: "POST", body: Schema.toStandardSchemaV1(DirectoryUser) },
        async (ctx) => {
          const { internalAdapter } = ctx.context;
          const key = { providerId: MICROSOFT_PROVIDER, accountId: ctx.body.objectId };
          const found = await internalAdapter.findAccountOwnerByKey(key);

          if (found?.kind === "owned") {
            return ctx.json({ userId: found.user.id });
          }

          if (found?.kind === "orphaned") {
            throw new APIError("CONFLICT", {
              message: `The Microsoft account ${ctx.body.objectId} belongs to no User; remove the account row before the next Directory sync`,
            });
          }

          const user = await internalAdapter
            .createUser(
              { email: ctx.body.email, name: ctx.body.name, emailVerified: false },
              { method: DIRECTORY_SYNC_METHOD },
            )
            .catch((cause: unknown) => {
              throw unavailable(
                `No User could be made for ${ctx.body.email}; another User may already hold that email`,
                cause,
              );
            });

          await internalAdapter
            .createAccount({ ...key, userId: user.id })
            .catch(async (cause: unknown) => {
              await internalAdapter.deleteUser(user.id);

              throw unavailable(`No Microsoft account could be kept for ${ctx.body.email}`, cause);
            });

          return ctx.json({ userId: user.id });
        },
      ),
    },
  }) satisfies BetterAuthPlugin;
