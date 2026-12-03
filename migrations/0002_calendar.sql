CREATE TABLE IF NOT EXISTS calendar_state (
  id INTEGER PRIMARY KEY CHECK(id = 1), sync_token TEXT, last_success TEXT,
  last_error TEXT, issue TEXT, lease_until TEXT, lease_owner TEXT
);
INSERT OR IGNORE INTO calendar_state(id) VALUES(1);
CREATE TABLE IF NOT EXISTS calendar_sources (
  google_id TEXT PRIMARY KEY, json TEXT NOT NULL, seen_generation TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS event_metadata (
  google_id TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'other' CHECK(type IN ('performance','practice','other')),
  visibility TEXT NOT NULL DEFAULT 'members' CHECK(visibility IN ('members','public')),
  public_title TEXT NOT NULL DEFAULT '', public_location TEXT NOT NULL DEFAULT '', public_description TEXT NOT NULL DEFAULT '',
  arrival TEXT NOT NULL DEFAULT '', rsvp_enabled INTEGER NOT NULL DEFAULT 1,
  rsvp_closed INTEGER NOT NULL DEFAULT 0, rsvp_deadline TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS event_occurrences (
  id TEXT PRIMARY KEY, google_id TEXT NOT NULL UNIQUE, series_id TEXT,
  occurrence_key TEXT NOT NULL UNIQUE, original_start TEXT NOT NULL,
  title TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, all_day INTEGER NOT NULL,
  start_instant TEXT NOT NULL, end_instant TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '', instructions TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('confirmed','tentative','canceled')),
  etag TEXT NOT NULL DEFAULT '', recurrence TEXT, raw_json TEXT NOT NULL,
  seen_generation TEXT NOT NULL, frozen_at TEXT, snapshot_issue TEXT,
  metadata_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS event_time ON event_occurrences(start_instant,status);
CREATE INDEX IF NOT EXISTS event_series ON event_occurrences(series_id,original_start);
CREATE TABLE IF NOT EXISTS event_responses (
  event_id TEXT NOT NULL REFERENCES event_occurrences(id) ON DELETE CASCADE,
  discord_id TEXT NOT NULL, response TEXT NOT NULL CHECK(response IN ('yes','no')),
  updated_at TEXT NOT NULL, PRIMARY KEY(event_id,discord_id)
);
CREATE TABLE IF NOT EXISTS event_rosters (
  event_id TEXT NOT NULL REFERENCES event_occurrences(id) ON DELETE CASCADE,
  discord_id TEXT NOT NULL, display_name TEXT NOT NULL,
  response TEXT CHECK(response IN ('yes','no')), PRIMARY KEY(event_id,discord_id)
);
CREATE TABLE IF NOT EXISTS event_tombstones (
  occurrence_key TEXT PRIMARY KEY, deleted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS event_metadata_ranges (
  series_id TEXT NOT NULL, original_start TEXT NOT NULL, metadata_id TEXT NOT NULL,
  PRIMARY KEY(series_id,original_start)
);
CREATE TABLE IF NOT EXISTS calendar_operations (
  id TEXT PRIMARY KEY, operation TEXT NOT NULL, source_id TEXT NOT NULL,
  destination_id TEXT, stage TEXT NOT NULL, created_at TEXT NOT NULL, error TEXT
);
