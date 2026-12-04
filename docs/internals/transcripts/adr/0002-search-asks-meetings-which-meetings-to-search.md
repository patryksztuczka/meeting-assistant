# Search asks Meetings which Meetings to search

**Status:** accepted, 2026-12-04.

Search must never show a Segment from a Meeting the Member has no Access to. Meetings owns Access in two halves (Meetings ADR 0007): a SQL predicate over its own tables and a current-Member check against the Organization snapshot. One search statement that joined the Access predicate would be fastest, but Transcripts would read Meetings' tables, and the current-Member half would have to be repeated in Transcripts' service.

Search asks Meetings first. `MeetingsService` lists the Meetings the Member reads that have a Recording, with their titles, through the same reader-scoped store read every other Meeting read uses. Transcripts then searches the newest Transcript of those Meetings only, and takes the titles from that list. Access stays in one place, and a change to how Meetings stores invitations or Shares cannot break Search.

Matching uses Postgres full-text search with the `simple` configuration after `unaccent`, because Postgres ships no Polish dictionary. Letter case and Polish diacritics do not matter, but words match whole: "spotkanie" does not find "spotkania". The tool description tells the assistant to try the other forms with `or`.

## Consequences

- Every Search runs two queries, and the second carries the id of every recorded Meeting the Member reads. The list grows with the Member's history; only Meetings with a Recording are on it, since only those can have a Transcript.
- Only the newest Transcript of a Meeting is searched, so every match is in what `getTranscript` returns for that Meeting.
- The migration enables the `unaccent` extension. It is a trusted extension, so a database owner without superuser rights can create it, but a Postgres provider must offer it.

## Considered options

- Joining the Access predicate in the search SQL: one statement, but Transcripts would read Meetings' tables and repeat the current-Member check.
- Passing a date range to Meetings to shorten the id list: a Meeting that started before the range can still have Segments inside it, so the range is applied to when each Segment was said instead.
- A Polish stemmer or Hunspell dictionary: not shipped with Postgres or common providers, so it would tie the product to a self-managed database.
