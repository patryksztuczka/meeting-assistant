import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@meeting-assistant/ui/components/card";

import { AI_ASSISTANTS_GUIDE_URL } from "../../../shared/brand/links.ts";

export const HomePage = () => (
  <Card>
    <CardHeader>
      <CardTitle>Your account is ready</CardTitle>
      <CardDescription>
        You use meeting-assistant through an AI assistant that supports MCP, such as Claude or
        Cursor.
      </CardDescription>
    </CardHeader>
    <CardContent className="grid gap-3 text-sm">
      <p>In your assistant, add a remote MCP server with this address:</p>
      <code className="rounded-md bg-muted px-3 py-2 font-mono break-all">
        {new URL("/api/mcp", globalThis.location.origin).href}
      </code>
      <p>
        The assistant opens this app to sign you in and asks you to allow the connection.{" "}
        <a href={AI_ASSISTANTS_GUIDE_URL} className="underline underline-offset-4">
          How to connect an AI assistant
        </a>
      </p>
    </CardContent>
  </Card>
);
