CREATE TABLE room_members (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  clear_through INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (room_id, name_key)
);

ALTER TABLE sessions
  ADD COLUMN member_id TEXT REFERENCES room_members(id) ON DELETE SET NULL;

ALTER TABLE messages
  ADD COLUMN member_id TEXT REFERENCES room_members(id) ON DELETE SET NULL;

CREATE INDEX messages_room_member_id
  ON messages (room_id, member_id, id);

CREATE TABLE message_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL,
  member_id TEXT NOT NULL REFERENCES room_members(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('edit', 'delete')),
  created_at INTEGER NOT NULL
);

CREATE INDEX message_events_room_id
  ON message_events (room_id, id);
