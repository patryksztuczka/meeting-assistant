# Postgres holds Bot Session state; the Durable Object drives it

**Status:** accepted, 2026-12-04.

Meetings ADR 0002 makes each Bot Session's Durable Object the only writer of its state and State history, but it does not say where that state lives. Keeping it in Durable Object storage would put it in two places, because reading a Meeting, listing Meetings, calendar sync and Delete all read Postgres. Two copies need a projection that lags during a Postgres outage and a second migration system, which root ADR 0011 refuses.

Postgres holds every Bot Session, its state and its State history, behind one store port in Meetings. The Durable Object stays the only writer after the first row: it loads the Bot Session, runs one pure function that decides the change, and commits it with a compare-and-set on a version number. In its own storage it keeps only the driver's working memory: the current attempt, when and what the Bot last reported, recent restarts, and whether transcription was requested. Postgres keeps the current attempt too, written with the change that starts it. Nothing else reads that memory, and losing it costs at most one restart, because the next wake rebuilds it from Postgres and from whether the container runs, and the restart takes the attempt after the one in Postgres, so it never writes over an earlier attempt's Audio Chunks.

`sendBot` creates the Meeting and its first `scheduled` Bot Session in one transaction, so it can answer at once. Every change after that goes through the Durable Object.

## Consequences

- A Postgres outage pauses transitions. The Bot keeps recording and retries its reports, the alarm retries itself, and a caller gets a typed 503. Audio Chunks never touch Postgres.
- A Heartbeat must not cost a Postgres write. The driver keeps the last loaded Bot Session in memory and only reloads it before a commit.
- After a crash between two steps, the driver does not replay anything. Each wake looks at the committed state, its memory and the container and works out the same command again, so commands must be safe to repeat.

## Considered options

- State in Durable Object storage, projected into Postgres: two representations that must agree, and two migration systems.
- The api Worker writes every transition and the Durable Object only keeps time: two writers of one state, which contradicts Meetings ADR 0002.
