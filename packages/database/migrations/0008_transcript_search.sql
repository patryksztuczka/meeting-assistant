create extension if not exists "unaccent";

create text search configuration "simple_unaccent" (copy = "simple");

alter text search configuration "simple_unaccent"
  alter mapping for "hword", "hword_part", "word" with "unaccent", "simple";

alter table "transcript_segments"
  add column "searchVector" tsvector
  generated always as (to_tsvector('simple_unaccent', "text")) stored;

create index "transcript_segments_searchVector_idx"
  on "transcript_segments" using gin ("searchVector");
