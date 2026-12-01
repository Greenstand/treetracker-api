# Multi-organization grower membership and allocation corrections

The existing grower_account_org relation permits multiple active affiliations for one grower UUID. Adding a membership must not replace the legacy primary organization, deactivate another affiliation, close project enrollments or change historical observations. The primary organization field is compatibility/profile context, never the source of new capture ownership.

The new migration adds `operation` to the existing audit table: old events retain `legacy_transfer`; new entries distinguish `membership_add` from `allocation_correction`. Historical transfers are not relabelled as non-destructive membership additions. No affiliation/capture rows are rewritten by this migration.

The admin integration's legacy-named grower organization endpoint now adds/reactivates only the selected membership. It preserves profile primary organization and uses a version check plus the existing idempotent request audit. Membership-only saves never allocate data. Explicit corrections require Greenstand-admin access, a destination project within the requested organization, a current preview and separate confirmation; project determines the organization for those allocated sessions/captures. Sessionless legacy captures and tree/token-linked assets are excluded from this bulk path.

Removing an affiliation needs its own explicit audited workflow and policy for future project availability; it must not be implemented as a side effect of adding another one. This PR does not claim that removal workflow is delivered. Existing confirmed allocations, contracts and earnings are unaffected by membership-only edits. Android selection/upload confirmation remains separate work.
