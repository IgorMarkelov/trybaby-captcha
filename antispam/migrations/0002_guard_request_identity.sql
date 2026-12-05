-- Guard query updates are deduplicated by update_id; ordinary requests retain the old identity rule.
DROP INDEX IF EXISTS request_identity;
CREATE UNIQUE INDEX IF NOT EXISTS request_identity ON events(user_id,event_at) WHERE kind='request' AND guard_present=0;
