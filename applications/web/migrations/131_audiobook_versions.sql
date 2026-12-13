-- Extra audio versions of a book, for example a narrated audiobook and a
-- text-to-speech one. The book's own audiobook row stays the primary
-- version, so clients and servers that know one audiobook per book keep
-- using it. Each version's files live in
-- <book folder>/.storyteller/audio-versions/<uuid>/, which the library
-- scanner skips. kind is 'narrated', 'tts' or NULL when unknown.
CREATE TABLE IF NOT EXISTS audiobook_version (
  uuid TEXT PRIMARY KEY NOT NULL DEFAULT (uuid ()),
  book_uuid TEXT NOT NULL,
  label TEXT,
  kind TEXT CHECK (kind IN ('narrated', 'tts')),
  duration REAL,
  file_size INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_audiobook_version_book ON audiobook_version (book_uuid, created_at);

-- Label and kind of a book's primary audiobook, kept apart from the
-- audiobook table so that table stays exactly as upstream Storyteller has it.
CREATE TABLE IF NOT EXISTS audiobook_primary_info (
  book_uuid TEXT PRIMARY KEY NOT NULL,
  label TEXT,
  kind TEXT CHECK (kind IN ('narrated', 'tts')),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE
);
