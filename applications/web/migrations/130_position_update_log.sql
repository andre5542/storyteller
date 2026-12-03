-- One row per position update a client sends (v2 positions or v3 progress),
-- including ones the server rejected. Diagnostic only: nothing reads it to
-- decide where a reader is. Rows older than 180 days are pruned on insert.
CREATE TABLE IF NOT EXISTS position_update_log (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  user_id TEXT NOT NULL,
  book_uuid TEXT NOT NULL,
  received_at TEXT NOT NULL,
  api TEXT NOT NULL,
  format TEXT,
  outcome TEXT NOT NULL,
  reason TEXT,
  device_id TEXT,
  device_name TEXT,
  user_agent TEXT,
  client_modified TEXT,
  from_progression REAL,
  from_modified TEXT,
  from_device_name TEXT,
  from_location TEXT,
  to_progression REAL,
  to_location TEXT,
  FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE,
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_position_update_log_user_received ON position_update_log (user_id, received_at);

CREATE INDEX IF NOT EXISTS idx_position_update_log_user_book_received ON position_update_log (user_id, book_uuid, received_at);
