create table "transcripts" (
  "id" uuid primary key default gen_random_uuid(),
  "meetingId" uuid not null references "meetings" ("id") on delete cascade,
  "botSessionId" uuid not null unique references "bot_sessions" ("id") on delete cascade,
  "recordingStartedAt" timestamptz not null,
  "speakers" jsonb not null,
  "createdAt" timestamptz not null
);

create index "transcripts_meetingId_createdAt_idx" on "transcripts" ("meetingId", "createdAt");

create table "transcript_segments" (
  "transcriptId" uuid not null references "transcripts" ("id") on delete cascade,
  "position" integer not null,
  "speaker" text not null,
  "startMs" integer not null check ("startMs" >= 0),
  "endMs" integer not null check ("endMs" >= "startMs"),
  "text" text not null,
  primary key ("transcriptId", "position")
);
