import { HttpAuthenticationLayer } from "@meeting-assistant/auth";
import { toHttpApiHandlers } from "@meeting-assistant/capability";
import { Api } from "@meeting-assistant/domain/api";
import { Layer } from "effect";
import { HttpApiBuilder, HttpApiScalar } from "effect/http-api";

import { MeetingsCapabilities } from "../capabilities/meetings.capabilities.ts";
import { MembersCapabilities } from "../capabilities/members.capabilities.ts";
import { OrganizationCapabilities } from "../capabilities/organization.capabilities.ts";
import { TodosCapabilities } from "../capabilities/todos.capabilities.ts";
import { TranscriptsCapabilities } from "../capabilities/transcripts.capabilities.ts";
import { AdminConsentHttpLayer } from "./admin-consent.http.ts";
import { GraphNotificationsHttpLayer } from "./graph-notifications.http.ts";
import { HealthHttpLayer } from "./health.http.ts";
import { TranscriptDownloadHttpLayer } from "./transcript-download.http.ts";

export const HttpLayer = Layer.mergeAll(
  HttpApiBuilder.layer(Api, { openapiPath: "/api/openapi.json" }).pipe(
    Layer.provide([
      HealthHttpLayer,
      toHttpApiHandlers(Api, "todos", TodosCapabilities),
      toHttpApiHandlers(Api, "organization", OrganizationCapabilities),
      toHttpApiHandlers(Api, "members", MembersCapabilities),
      toHttpApiHandlers(Api, "meetings", MeetingsCapabilities),
      toHttpApiHandlers(Api, "transcripts", TranscriptsCapabilities),
    ]),
    Layer.provide(HttpAuthenticationLayer),
  ),
  TranscriptDownloadHttpLayer,
  GraphNotificationsHttpLayer,
  AdminConsentHttpLayer,
  HttpApiScalar.layer(Api, { path: "/api/docs" }),
);
