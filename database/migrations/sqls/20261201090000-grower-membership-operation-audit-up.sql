ALTER TABLE treetracker.grower_organization_transfer ADD COLUMN operation text NOT NULL DEFAULT 'legacy_transfer' CHECK(operation IN ('legacy_transfer','membership_add','allocation_correction'));
