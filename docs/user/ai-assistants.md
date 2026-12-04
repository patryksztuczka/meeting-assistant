# Connecting an AI assistant

meeting-assistant is used through an AI assistant that supports MCP, such as Claude or Cursor. Through it you send a Notetaker to a meeting, follow what it did and get the Transcript afterwards ([Meetings and Transcripts](meetings.md)).

## Connect

1. In your assistant, add a remote MCP server with the address of the app followed by `/api/mcp`, for example `https://app.example.com/api/mcp`.
2. The assistant opens the app in your browser. Sign in with Microsoft if you are not signed in yet ([Signing in](sign-in.md)).
3. The app shows which assistant is asking and what it will be able to do. Choose **Allow**.

Your browser then goes back to the assistant. It acts as you: it sees only the meetings and Transcripts you may read, and it can send and cancel your Notetakers.

For a task that takes several steps, such as "list this week's meetings and tell me which ones have no Transcript", the assistant can write a short program and run it with the `execute` tool instead of calling each tool in turn. The program can do only what the assistant could do through its other tools, runs in a sandbox, and stops after 10 seconds.

## Say no

Choose **Deny** on the same screen. The assistant gets nothing and goes back to where it started.

## Good to know

- The request to connect works for 10 minutes. If the app says it expired, start again from your assistant.
- Deleting a meeting through the assistant is permanent: its recording and Transcript go with it, and there is no undo.
