# NDM grower organization transfer history

Added through the Admin Panel integration. Migration `20261122110000-grower-organization-transfer-audit` originally recorded platform-admin primary-organization transfers. The table name is retained for compatibility; new operations follow the [multi-organization membership model](multi-organization-membership.md).

```mermaid
erDiagram
    grower_account ||--o{ grower_organization_transfer : transfer_history
    grower_organization_transfer {
      uuid id PK
      uuid request_id UK
      varchar request_hash
      uuid grower_account_id FK
      uuid previous_organization_id
      uuid new_organization_id
      uuid administrator_id
      text administrator_name
      text reason
      jsonb closed_project_ids
      timestamptz created_at
    }
```

The Admin API locks the grower, verifies the exact profile version and platform role, and adds/reactivates the requested organization link. Existing memberships and project enrollments remain active; no project-removal events are emitted. The `20261201090000-grower-membership-operation-audit` migration labels historical records `legacy_transfer`, new additions `membership_add` and explicitly confirmed project allocations `allocation_correction`. New membership-only changes never move sessions/captures/contracts/payments or staff Keycloak/Stripe identities. The allocation audit records previous ownership and exact affected IDs when observations are explicitly reassigned.

Organization UUIDs refer to Stakeholder; actor UUIDs refer to Keycloak. No cross-service foreign keys are added. API request replay is idempotent. Applied in verified dev only, with rollback rehearsal and disposable synthetic tests for conflicts, concurrent memberships and audit attribution. Down migration drops audit history.
