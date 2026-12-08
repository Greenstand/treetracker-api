CREATE TABLE treetracker.capture_matching_event (
 id uuid PRIMARY KEY,
 request_id uuid NOT NULL UNIQUE,
 request_hash varchar(64) NOT NULL,
 capture_id uuid NOT NULL UNIQUE REFERENCES treetracker.capture(id),
 tree_id uuid NOT NULL REFERENCES treetracker.tree(id),
 organization_id uuid NOT NULL,
 project_id uuid,
 reviewer_id uuid NOT NULL,
 decision text NOT NULL CHECK(decision IN ('existing_tree','new_tree')),
 reason text NOT NULL CHECK(length(btrim(reason))>0),
 capture_version timestamptz NOT NULL,
 tree_version timestamptz,
 previous_latest_capture_id uuid,
 distance_m numeric,
 policy jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX capture_matching_event_organization_created ON treetracker.capture_matching_event(organization_id,created_at DESC,id);
