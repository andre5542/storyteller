-- Fork addition: reading and listening sessions sent by a user's devices
-- (KOReader plugin, CrossInk X3, the app and the web reader), for the
-- unified reading and listening stats.
--
-- Additive only: position, progression and progression history are not
-- touched. One row per session, keyed by an id the device made. A device
-- resends a session with a growing total while it is still open, so a
-- resend updates the row instead of adding time twice.
CREATE TABLE IF NOT EXISTS reading_session (
  uuid TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  book_uuid TEXT NOT NULL,
  -- Reading text or listening to audio. Read-along in the app counts as
  -- listening; format keeps it apart.
  kind TEXT NOT NULL CHECK (kind IN ('read', 'listen')),
  format TEXT NOT NULL CHECK (format IN ('ebook', 'audiobook', 'readaloud')),
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  started TEXT NOT NULL,
  ended TEXT NOT NULL,
  -- Active time in real clock seconds, idle pauses left out by the device
  seconds INTEGER NOT NULL,
  -- The device's offset from UTC when the session started, in minutes, so
  -- a session counts toward the day it happened where the reader was
  utc_offset INTEGER,
  start_progression REAL,
  end_progression REAL,
  pages INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE,
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_reading_session_user_started ON reading_session (user_id, started);

CREATE INDEX IF NOT EXISTS idx_reading_session_user_book ON reading_session (user_id, book_uuid);
