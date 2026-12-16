-- Fork addition: highlights, notes and bookmarks synced between a user's
-- devices (KOReader plugin, CrossInk X3, the app and the web).
--
-- Additive only: nothing here touches position or progression sync. Table
-- names avoid upstream's proposed "highlight", "bookmark" and "note" tables
-- (GitLab MR 640) so both can live side by side if that lands.
--
-- One row per annotation, keyed by a UUID the device made. A deleted
-- annotation stays as a tombstone (deleted_at set, text cleared) so other
-- devices learn about the deletion. revision is a server-wide counter that
-- grows on every change; devices ask for "changes since revision N".
CREATE TABLE IF NOT EXISTS annotation (
  uuid TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  book_uuid TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('highlight', 'note', 'bookmark')),
  -- Which file the device's references point into
  origin_format TEXT NOT NULL CHECK (origin_format IN ('ebook', 'readaloud')),
  quote TEXT,
  prefix TEXT,
  suffix TEXT,
  note TEXT,
  chapter TEXT,
  progression REAL,
  -- The device's own colour name and drawing style, stored as sent. Each
  -- device maps them to what it can show.
  color TEXT,
  style TEXT,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  created TEXT NOT NULL,
  modified TEXT NOT NULL,
  deleted TEXT,
  revision INTEGER NOT NULL,
  anchor_status TEXT NOT NULL DEFAULT 'pending' CHECK (
    anchor_status IN ('pending', 'exact', 'relocated', 'unanchored')
  ),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE,
  FOREIGN KEY (book_uuid) REFERENCES book (uuid) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_annotation_user_revision ON annotation (user_id, revision);

CREATE INDEX IF NOT EXISTS idx_annotation_user_book ON annotation (user_id, book_uuid);

CREATE INDEX IF NOT EXISTS idx_annotation_pending ON annotation (anchor_status)
WHERE
  anchor_status = 'pending';

-- Where an annotation starts and ends, in each format the book has. The
-- device's own references are stored with source = 'device'; the server
-- adds the other kinds (char, crengine, epubcfi) and the other format with
-- source = 'server' once it has checked the quote against the book.
CREATE TABLE IF NOT EXISTS annotation_anchor (
  annotation_uuid TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('ebook', 'readaloud')),
  edge TEXT NOT NULL CHECK (edge IN ('start', 'end')),
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'device' CHECK (source IN ('device', 'server')),
  PRIMARY KEY (annotation_uuid, format, edge, kind),
  FOREIGN KEY (annotation_uuid) REFERENCES annotation (uuid) ON DELETE CASCADE
);
