import { McpAuthenticationLayer } from "@meeting-assistant/auth";
import { toToolkitHandlers } from "@meeting-assistant/capability";
import { toCodeMode, toCodeModeHandlers } from "@meeting-assistant/capability/code-mode";
import { CurrentUser } from "@meeting-assistant/domain/identity/current-user";
import { MeetingsToolkit } from "@meeting-assistant/domain/meetings/meetings.contracts";
import { MembersToolkit } from "@meeting-assistant/domain/meetings/members.contracts";
import { OrganizationToolkit } from "@meeting-assistant/domain/organization/organization.contracts";
import { TodosToolkit } from "@meeting-assistant/domain/todos/todos.contracts";
import { TranscriptsToolkit } from "@meeting-assistant/domain/transcripts/transcripts.contracts";
import { Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";

import { MeetingsCapabilities } from "../capabilities/meetings.capabilities.ts";
import { MembersCapabilities } from "../capabilities/members.capabilities.ts";
import { OrganizationCapabilities } from "../capabilities/organization.capabilities.ts";
import { TodosCapabilities } from "../capabilities/todos.capabilities.ts";
import { TranscriptsCapabilities } from "../capabilities/transcripts.capabilities.ts";

const McpTransportLayer = McpServer.layerHttpRequestScoped({
  name: "meeting-assistant",
  version: "1.0.0",
  path: "/api/mcp",
  protocols: [McpProtocol.v2026_07_28],
}).pipe(Layer.orDie, Layer.provide(McpAuthenticationLayer));

const CodeMode = toCodeMode([
  ...OrganizationCapabilities,
  ...MembersCapabilities,
  ...MeetingsCapabilities,
  ...TranscriptsCapabilities,
  ...TodosCapabilities,
]);

export const McpLayer = Layer.mergeAll(
  McpServer.toolkit(OrganizationToolkit).pipe(
    Layer.provide(toToolkitHandlers(OrganizationToolkit, OrganizationCapabilities, [CurrentUser])),
  ),
  McpServer.toolkit(MembersToolkit).pipe(
    Layer.provide(toToolkitHandlers(MembersToolkit, MembersCapabilities, [CurrentUser])),
  ),
  McpServer.toolkit(MeetingsToolkit).pipe(
    Layer.provide(toToolkitHandlers(MeetingsToolkit, MeetingsCapabilities, [CurrentUser])),
  ),
  McpServer.toolkit(TranscriptsToolkit).pipe(
    Layer.provide(toToolkitHandlers(TranscriptsToolkit, TranscriptsCapabilities, [CurrentUser])),
  ),
  McpServer.toolkit(TodosToolkit).pipe(
    Layer.provide(toToolkitHandlers(TodosToolkit, TodosCapabilities, [CurrentUser])),
  ),
  McpServer.toolkit(CodeMode.toolkit).pipe(
    Layer.provide(toCodeModeHandlers(CodeMode, [CurrentUser])),
  ),
).pipe(Layer.provide(McpTransportLayer));
