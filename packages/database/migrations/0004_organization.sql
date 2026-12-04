create table "organizations" (
  "id" smallint primary key default 1 check ("id" = 1),
  "connectedAt" timestamptz,
  "connectedBy" text references "users" ("id") on delete set null,
  "policy" jsonb,
  "version" integer not null default 0,
  "directorySyncedAt" timestamptz
);

insert into "organizations" ("id") values (1);

create table "members" (
  "userId" text primary key references "users" ("id") on delete restrict,
  "entraObjectId" text unique,
  "name" text not null,
  "email" text not null,
  "addresses" text[] not null,
  "isAdmin" boolean not null default false,
  "joinedAt" timestamptz not null,
  "leftAt" timestamptz,
  check ("leftAt" is null or not "isAdmin")
);

create table "admin_consent_requests" (
  "stateHash" text primary key,
  "requestedBy" text not null references "users" ("id") on delete cascade,
  "createdAt" timestamptz not null,
  "expiresAt" timestamptz not null,
  "consumedAt" timestamptz
);
