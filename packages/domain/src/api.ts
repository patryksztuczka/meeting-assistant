import { HttpApi, OpenApi } from "effect/http-api";

import { MeetingsHttpApi } from "./meetings/meetings.contracts.ts";
import { MembersHttpApi } from "./meetings/members.contracts.ts";
import { OrganizationHttpApi } from "./organization/organization.contracts.ts";
import { HealthHttpApi } from "./system/health.http-api.ts";
import { RequestValidation } from "./system/request-validation.ts";
import { TranscriptsHttpApi } from "./transcripts/transcripts.contracts.ts";

export class Api extends HttpApi.make("meeting-assistant")
  .add(HealthHttpApi)
  .add(OrganizationHttpApi)
  .add(MembersHttpApi)
  .add(MeetingsHttpApi)
  .add(TranscriptsHttpApi)
  .middleware(RequestValidation)
  .annotateMerge(OpenApi.annotations({ title: "meeting-assistant API" })) {}
