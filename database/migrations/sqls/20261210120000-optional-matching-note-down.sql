-- Refuse rollback if optional notes were used; never fabricate historical reasons.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM treetracker.capture_matching_event WHERE reason IS NULL) THEN
  RAISE EXCEPTION 'Cannot restore mandatory notes while matching events have no note';
 END IF;
END $$;
ALTER TABLE treetracker.capture_matching_event DROP CONSTRAINT capture_matching_event_reason_check;
ALTER TABLE treetracker.capture_matching_event ALTER COLUMN reason SET NOT NULL;
ALTER TABLE treetracker.capture_matching_event ADD CONSTRAINT capture_matching_event_reason_check CHECK(length(btrim(reason))>0);
