import { HttpApi, OpenApi } from "effect/http-api";

import { MeetingsHttpApi } from "./meetings/meetings.contracts.ts";
import { HealthHttpApi } from "./system/health.http-api.ts";
import { TodosHttpApi } from "./todos/todos.contracts.ts";
import { TranscriptsHttpApi } from "./transcripts/transcripts.contracts.ts";

export class Api extends HttpApi.make("meeting-assistant")
  .add(HealthHttpApi)
  .add(TodosHttpApi)
  .add(MeetingsHttpApi)
  .add(TranscriptsHttpApi)
  .annotateMerge(OpenApi.annotations({ title: "meeting-assistant API" })) {}
