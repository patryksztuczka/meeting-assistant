# MCP is the primary interface, and the server writes no summaries

**Status:** accepted, 2026-12-04.

The people who use this product already ask an AI assistant for their work. A web app with lists, a player and a search box would rebuild what hosted notetakers already sell, and every screen would be a second way to reach operations the MCP tools offer anyway. A summary written on the server would need a model, a prompt tuned for Polish and English, and a stored text that retention has to find and delete.

Every product operation is an MCP tool first: sending and cancelling a Notetaker, listing and reading Meetings and Transcripts, Search, Shares, Delete, Bot Policies and the Organization Policy. Each is one contract (root ADR 0014), so HttpApi gets it too, but no screen is built for it. The web app holds only what a browser must do: Sign-in, an MCP client's Consent, and the Admin Consent callback. The server stores Transcripts and nothing derived from them; the assistant that fetches a Transcript summarises it with the user's own model and prompt.

## Consequences

- A Member without an MCP client cannot read a Transcript in v1.
- Tool output is written for a model to read. A Transcript comes as Markdown, WebVTT or JSON, and one too long for a tool result comes as an MCP resource or a short-lived signed link.
- Admins set up the Organization from their assistant, so admin tools must refuse a Member who is not an Admin with a message a model can relay.
- Nothing but the Transcript and its Segments holds what was said, so Delete and retention have nothing else to find.

## Considered options

- A web app for reading and sharing Transcripts: a second interface to keep in step, for users who already work in an assistant.
- Summaries on the server with Workers AI: a model cost per Meeting, unproven quality in Polish, and more text to delete under retention.
