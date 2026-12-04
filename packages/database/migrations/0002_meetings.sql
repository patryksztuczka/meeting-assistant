create table "meetings" (
  "id" uuid primary key default gen_random_uuid(),
  "ownerId" text not null references "users" ("id") on delete restrict,
  "link" text not null,
  "platform" text not null check ("platform" in ('teams', 'meet')),
  "startsAt" timestamptz not null,
  "endsAt" timestamptz,
  "createdAt" timestamptz not null
);

create index "meetings_ownerId_startsAt_idx" on "meetings" ("ownerId", "startsAt");

create index "meetings_link_startsAt_idx" on "meetings" ("link", "startsAt");

create table "bot_sessions" (
  "id" uuid primary key default gen_random_uuid(),
  "meetingId" uuid not null references "meetings" ("id") on delete cascade,
  "state" text not null check ("state" in ('scheduled', 'starting', 'in_lobby', 'recording', 'processing', 'done', 'not_admitted', 'failed', 'cancelled')),
  "version" integer not null default 0,
  "attempt" integer not null default 0 check ("attempt" >= 0),
  "link" text not null,
  "notetakerName" text not null,
  "chatMessage" text not null,
  "rules" jsonb not null,
  "scheduledFor" timestamptz not null,
  "recordingStartedAt" timestamptz,
  "recordingEndedAt" timestamptz,
  "endedAt" timestamptz,
  "createdAt" timestamptz not null
);

create index "bot_sessions_meetingId_createdAt_idx" on "bot_sessions" ("meetingId", "createdAt");

create unique index "bot_sessions_one_active_per_meeting_uidx" on "bot_sessions" ("meetingId") where "state" in ('scheduled', 'starting', 'in_lobby', 'recording', 'processing');

create index "bot_sessions_active_scheduledFor_idx" on "bot_sessions" ("scheduledFor") where "state" in ('scheduled', 'starting', 'in_lobby', 'recording', 'processing');

create table "bot_session_history_entries" (
  "botSessionId" uuid not null references "bot_sessions" ("id") on delete cascade,
  "version" integer not null,
  "at" timestamptz not null,
  "state" text not null,
  "reason" text not null,
  "detail" text,
  primary key ("botSessionId", "version")
);
