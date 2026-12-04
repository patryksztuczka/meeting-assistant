import { HttpApi, OpenApi } from "effect/http-api";

import { SignInMethodsHttpApi } from "./identity/sign-in-methods.http-api.ts";
import { MeetingsHttpApi } from "./meetings/meetings.contracts.ts";
import { HealthHttpApi } from "./system/health.http-api.ts";
import { TodosHttpApi } from "./todos/todos.contracts.ts";
import { TranscriptsHttpApi } from "./transcripts/transcripts.contracts.ts";

export class Api extends HttpApi.make("meeting-assistant")
  .add(HealthHttpApi)
  .add(SignInMethodsHttpApi)
  .add(TodosHttpApi)
  .add(MeetingsHttpApi)
  .add(TranscriptsHttpApi)
  .annotateMerge(OpenApi.annotations({ title: "meeting-assistant API" })) {}
