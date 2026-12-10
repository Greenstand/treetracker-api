ALTER TABLE treetracker.capture_matching_event DROP CONSTRAINT capture_matching_event_reason_check;
ALTER TABLE treetracker.capture_matching_event ALTER COLUMN reason DROP NOT NULL;
ALTER TABLE treetracker.capture_matching_event ADD CONSTRAINT capture_matching_event_reason_check CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 2000);
