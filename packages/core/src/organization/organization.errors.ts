import { Schema } from "effect";

export class DirectoryUnavailableError extends Schema.TaggedError<
  DirectoryUnavailableError,
  { readonly brand: unique symbol }
>()("DirectoryUnavailableError", { cause: Schema.Defect() }) {}

export class ConnectionNotGrantedError extends Schema.TaggedError<
  ConnectionNotGrantedError,
  { readonly brand: unique symbol }
>()("ConnectionNotGrantedError", { missingRoles: Schema.Array(Schema.String) }) {}

export class MicrosoftUnavailableError extends Schema.TaggedError<
  MicrosoftUnavailableError,
  { readonly brand: unique symbol }
>()("MicrosoftUnavailableError", { cause: Schema.Defect() }) {}

export class UserAccountsUnavailableError extends Schema.TaggedError<
  UserAccountsUnavailableError,
  { readonly brand: unique symbol }
>()("UserAccountsUnavailableError", { cause: Schema.Defect() }) {}

export class OrganizationJobPublishError extends Schema.TaggedError<
  OrganizationJobPublishError,
  { readonly brand: unique symbol }
>()("OrganizationJobPublishError", { cause: Schema.Defect() }) {}
