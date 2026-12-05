-- All timestamps in seconds UTC. Only normalized data; no names, bios, messages or invite URLs.
CREATE TABLE IF NOT EXISTS events (
  update_id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('request','join','leave','command')),
  user_id INTEGER NOT NULL,
  event_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('main','modal','other','unknown')),
  status TEXT NOT NULL,
  actor TEXT,
  via_join_request INTEGER,
  via_chat_folder INTEGER,
  invite_present INTEGER NOT NULL DEFAULT 0,
  invite_creator_is_bot INTEGER,
  invite_requires_request INTEGER,
  guard_present INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_received ON events(received_at,kind);
CREATE INDEX IF NOT EXISTS events_user ON events(user_id,kind,event_at DESC,update_id DESC);
CREATE INDEX IF NOT EXISTS events_status ON events(status,updated_at);
-- Separate deduplication for repeated request notifications with the same Telegram date.
CREATE UNIQUE INDEX IF NOT EXISTS request_identity ON events(user_id,event_at) WHERE kind='request';
CREATE TABLE IF NOT EXISTS admin_cursors (
  user_id INTEGER PRIMARY KEY,
  last_summary INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
