# The Bot protocol: env at start, SIGTERM to leave, HTTP to its own Durable Object

**Status:** accepted, 2026-12-04.

Our deploys restart the Durable Object but leave a running Bot alone (Meetings ADR 0002), so for the length of a meeting an old Bot talks to new code, and a restart can start a new Bot under a Bot Session that began on old code. Every message between them has to survive two versions. The Bot also has to upload Audio Chunks somewhere without holding a credential that reaches other Bot Sessions' audio.

The protocol has three channels, and only one of them carries requests. The Durable Object passes everything the Bot needs as environment variables when it starts the container, once. It sends one signal during the run: `SIGTERM` means leave the meeting, upload the last chunk and exit; the Durable Object kills the container if it is still running a minute later. The Bot sends reports, heartbeats, Audio Chunks and Speaker Timeline parts over HTTP to a fixed internal host, and the container's outbound intercept routes that host to the Bot Session's own Durable Object. No secret goes into the container, and a Bot cannot name another Bot Session.

Every path starts with the major version, `/v1/`, and every report carries the protocol version. Inside a major version, changes are additive: new optional fields and new report kinds. The Durable Object accepts a report kind it does not know and logs it, so an old Durable Object never makes a new Bot retry forever. A breaking change adds `/v2/` next to `/v1/`, and `/v1/` goes once no Bot Session started before the change can still run. The launch environment only gains optional variables with defaults.

## Consequences

- Nothing in the Bot listens for requests, so the Durable Object never calls into it and that direction has nothing to version.
- The shared schemas live in the domain package, because both the Bot and the Durable Object decode them.
- An Audio Chunk passes through the Durable Object on its way to storage. A 30-second chunk is about 120 KB, which it can carry.

## Considered options

- Object storage credentials in the container: a secret scoped to the whole bucket.
- Presigned upload URLs: the same credentials in the Worker, plus a request to the Durable Object for every chunk anyway. It stays the fallback if the intercept fails with internet access turned on.
- An HTTP server inside the Bot: the Durable Object would call into the Bot, and both directions would need versioning.
