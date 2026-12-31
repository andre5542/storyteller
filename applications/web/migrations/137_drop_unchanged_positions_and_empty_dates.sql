-- Fork addition. Places that a device sent again without any change are no
-- longer logged, so the ones logged before go too. Accepted, rejected and
-- failed updates stay.
DELETE FROM position_update_log
WHERE
  outcome = 'unchanged';

-- Calibre writes 0101-01-01 in a book that has no date. Imports now read it
-- as no date. Only that exact date is cleared: no other date is touched.
UPDATE book
SET
  publication_date = NULL
WHERE
  publication_date LIKE '0101-01-01%';
