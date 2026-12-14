-- Each audio version can keep the read-aloud that was aligned to it. The
-- book's own read-aloud always belongs to the main audiobook; when another
-- version is made the main one, the old main's read-aloud is kept in
-- <book folder>/.storyteller/readaloud-versions/<uuid>.epub and the new
-- main's kept read-aloud (if any) takes its place. These columns record
-- the alignment details of a kept read-aloud; readaloud_aligned_at is NULL
-- when the version has none.
ALTER TABLE audiobook_version ADD COLUMN readaloud_aligned_at TEXT;
ALTER TABLE audiobook_version ADD COLUMN readaloud_aligned_with TEXT;
ALTER TABLE audiobook_version ADD COLUMN readaloud_aligned_by_storyteller_version TEXT;
