import { Context, Effect, Layer } from "effect";

import { defaultOrganizationPolicy } from "./organization-policy.ts";
import type { OrganizationPolicy } from "./organization-policy.ts";

export interface OrganizationPoliciesApi {
  readonly current: Effect.Effect<OrganizationPolicy>;
}

export class OrganizationPolicies extends Context.Service<
  OrganizationPolicies,
  OrganizationPoliciesApi
>()("meeting-assistant/core/organization/OrganizationPolicies", {
  make: Effect.succeed({
    current: Effect.succeed(defaultOrganizationPolicy).pipe(
      Effect.withSpan("OrganizationPolicies.current"),
    ),
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
