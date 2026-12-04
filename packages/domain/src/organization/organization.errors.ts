import { Schema } from "effect";

import { UserId } from "../identity/user.ts";

export class NotAMemberError extends Schema.TaggedError<
  NotAMemberError,
  { readonly brand: unique symbol }
>()("NotAMemberError", {}, { httpApiStatus: 403 }) {
  override get message(): string {
    return "Only Members of the Organization can do this. Someone who joined recently becomes a Member after the next Directory sync.";
  }
}

export class NotAnAdminError extends Schema.TaggedError<
  NotAnAdminError,
  { readonly brand: unique symbol }
>()("NotAnAdminError", { operation: Schema.String }, { httpApiStatus: 403 }) {
  override get message(): string {
    return `Only an Admin can ${this.operation}. Ask an Admin of your Organization.`;
  }
}

export class MemberNotFoundError extends Schema.TaggedError<
  MemberNotFoundError,
  { readonly brand: unique symbol }
>()("MemberNotFoundError", { userId: UserId }, { httpApiStatus: 404 }) {}

export class LastAdminError extends Schema.TaggedError<
  LastAdminError,
  { readonly brand: unique symbol }
>()("LastAdminError", { userId: UserId }, { httpApiStatus: 409 }) {
  override get message(): string {
    return "This Member is the last Admin. Make another Member an Admin first.";
  }
}
