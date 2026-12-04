create table "graph_subscriptions" (
  "id" text primary key,
  "memberId" text not null unique references "users" ("id") on delete cascade,
  "clientStateHash" text not null,
  "expiresAt" timestamptz not null,
  "createdAt" timestamptz not null,
  "renewedAt" timestamptz
);

create table "calendar_sync_states" (
  "memberId" text primary key references "users" ("id") on delete cascade,
  "version" integer not null default 0,
  "deltaWindowStart" timestamptz,
  "deltaCursor" text,
  "nearReconciledAt" timestamptz,
  "farReconciledAt" timestamptz,
  "failingSince" timestamptz,
  "failure" text,
  check (("failingSince" is null) = ("failure" is null))
);

create table "calendar_event_groups" (
  "iCalUId" text primary key,
  "revision" integer not null default 0
);

create table "calendar_events" (
  "memberId" text not null references "users" ("id") on delete cascade,
  "graphEventId" text not null,
  "iCalUId" text not null references "calendar_event_groups" ("iCalUId"),
  "kind" text not null check ("kind" in ('single', 'occurrence', 'exception')),
  "seriesMasterId" text,
  "subject" text,
  "startsAt" timestamptz not null,
  "endsAt" timestamptz not null,
  "allDay" boolean not null,
  "cancelled" boolean not null,
  "isPrivate" boolean not null,
  "isOrganizer" boolean not null,
  "organizer" jsonb,
  "response" text not null,
  "respondedAt" timestamptz,
  "attendees" jsonb not null,
  "onlineMeetingUrl" text,
  "location" text,
  "bodyUrls" jsonb not null,
  "contentHash" text not null,
  "lastModifiedAt" timestamptz not null,
  "removedAt" timestamptz,
  "syncedAt" timestamptz not null,
  primary key ("memberId", "graphEventId"),
  check (not "isPrivate" or "subject" is null)
);

create index "calendar_events_iCalUId_idx" on "calendar_events" ("iCalUId");

create index "calendar_events_live_memberId_startsAt_idx" on "calendar_events" ("memberId", "startsAt")
  where "removedAt" is null;

create index "calendar_events_startsAt_idx" on "calendar_events" ("startsAt");

create index "calendar_events_endsAt_idx" on "calendar_events" ("endsAt");

create index "calendar_events_memberId_seriesMasterId_idx" on "calendar_events" ("memberId", "seriesMasterId")
  where "seriesMasterId" is not null;

create table "calendar_schedule_runs" (
  "key" text primary key,
  "startedAt" timestamptz not null,
  "completedAt" timestamptz
);
