# Connecting an AI assistant

meeting-assistant is used through an AI assistant that supports MCP, such as Claude or Cursor. Through it you send a Notetaker to a meeting, follow what it did and get the Transcript afterwards ([Meetings and Transcripts](meetings.md)).

## Connect

1. In your assistant, add a remote MCP server with the address of the app followed by `/api/mcp`, for example `https://app.example.com/api/mcp`.
2. The assistant opens the app in your browser. Sign in with Microsoft if you are not signed in yet ([Signing in](sign-in.md)).
3. The app shows which assistant is asking and what it will be able to do. Choose **Allow**.

Your browser then goes back to the assistant. It acts as you: it sees only the meetings and Transcripts you may read, and it can send and cancel your Notetakers.

For a task that takes several steps, such as "list this week's meetings and tell me which ones have no Transcript", the assistant can write a short program and run it with the `execute` tool instead of calling each tool in turn. The program can do only what the assistant could do through its other tools, runs in a sandbox, and stops after 10 seconds.

## What to ask

Talk to the assistant the way you would to a colleague who has your meeting notes. Some requests to start with:

> Which of my meetings this week will get a Notetaker?
>
> Skip the Notetaker for Friday's 1:1 with Ana.
>
> Send a Notetaker to https://meet.google.com/abc-defg-hij
>
> Did the Notetaker get into my 10:00 meeting?
>
> Summarise yesterday's planning meeting and list who agreed to do what.
>
> Save the transcript of my last meeting as `daily.md`.
>
> What did we decide about the budget in November?

[Notetakers and Transcripts](meetings.md) has the rest, and [Running your Organization](organization.md) has the requests only an Admin can make.

Only Members of the Organization can use the tools. If the assistant says you are not a Member, you probably joined your Microsoft 365 organization recently: you become a Member after the next directory sync, which runs once a day.

## Say no

Choose **Deny** on the same screen. The assistant gets nothing and goes back to where it started.

## Good to know

- The request to connect works for 10 minutes. If the app says it expired, start again from your assistant.
- Deleting a meeting through the assistant is permanent: its recording and Transcript go with it, and there is no undo.
