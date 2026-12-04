create table "meeting_shares" (
  "meetingId" uuid not null references "meetings" ("id") on delete cascade,
  "userId" text not null references "users" ("id") on delete cascade,
  "sharedBy" text not null references "users" ("id") on delete cascade,
  "createdAt" timestamptz not null,
  primary key ("meetingId", "userId")
);

create index "meeting_shares_userId_idx" on "meeting_shares" ("userId");
