-- Fork addition: bring back alignment reports that migrations 95 and 96
-- could not import on servers coming from Storyteller 2.x. The work is in
-- src/database/migrations/136_restore_alignment_reports.sql.ts.
SELECT
  136 AS restore_alignment_reports;
