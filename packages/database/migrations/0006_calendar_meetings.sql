alter table "meetings"
  add column "source" text not null default 'ad_hoc' check ("source" in ('ad_hoc', 'calendar')),
  add column "iCalUId" text unique,
  add column "title" text,
  add column "occurrence" boolean not null default false,
  add column "organizerName" text,
  add column "organizerEmail" text,
  add column "standing" text check ("standing" in ('attend', 'cancelled', 'no_longer_a_meeting', 'skipped', 'bot_policy')),
  add column "notetakerName" text,
  add column "chatMessage" text,
  add constraint "meetings_calendar_fields_check" check (
    ("source" = 'calendar') = ("iCalUId" is not null)
    and ("source" = 'ad_hoc' or ("standing" is not null and "notetakerName" is not null and "chatMessage" is not null and "endsAt" is not null))
  );

create table "meeting_attendees" (
  "meetingId" uuid not null references "meetings" ("id") on delete cascade,
  "userId" text not null references "users" ("id") on delete restrict,
  "role" text not null check ("role" in ('organizer', 'attendee')),
  "response" text not null,
  primary key ("meetingId", "userId")
);

create index "meeting_attendees_userId_idx" on "meeting_attendees" ("userId");

create table "calendar_plans" (
  "iCalUId" text primary key,
  "version" integer not null check ("version" > 0),
  "calendarRevision" integer not null,
  "organizationVersion" integer not null,
  "meetingId" uuid references "meetings" ("id") on delete set null,
  "startsAt" timestamptz,
  "plannedAt" timestamptz not null
);

create index "calendar_plans_startsAt_idx" on "calendar_plans" ("startsAt");

create table "meeting_skips" (
  "meetingId" uuid not null references "meetings" ("id") on delete cascade,
  "userId" text not null references "users" ("id") on delete cascade,
  "createdAt" timestamptz not null,
  primary key ("meetingId", "userId")
);

create table "bot_policies" (
  "userId" text primary key references "users" ("id") on delete cascade,
  "botPolicy" text not null check ("botPolicy" in ('all', 'organized_by_me', 'none')),
  "updatedAt" timestamptz not null
);
