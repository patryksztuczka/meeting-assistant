import { Context } from "effect";
import type { Effect } from "effect";

import type {
  ConnectionNotGrantedError,
  MicrosoftUnavailableError,
} from "./organization.errors.ts";

export interface MicrosoftTenantApi {
  readonly adminConsentUrl: (state: string) => string;
  readonly verifyConnection: Effect.Effect<
    void,
    ConnectionNotGrantedError | MicrosoftUnavailableError
  >;
}

export class MicrosoftTenant extends Context.Service<MicrosoftTenant, MicrosoftTenantApi>()(
  "meeting-assistant/core/organization/MicrosoftTenant",
) {}
