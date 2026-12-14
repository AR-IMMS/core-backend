# Handoff Specification: Fleet Agent Inventory Summary (`GetInventorySummary`)

- **Date:** 2026-12-14 (V2 Summary Redesign)
- **Owner Boundary:** `shared-docs` (`fleet.proto`, `grpc-contract-v1.md`, `fleet-identity-inventory-v1.openapi.yaml`) + `fleet-manager` (Go) + `core-backend` (`GET /api/v1/fleet/agents/summary`)

---

## 1. Shared Proto Contract (`docs/shared/contracts/fleet-management/proto/arimms/fleet/v1/fleet.proto`)

```protobuf
message GetInventorySummaryRequest {}

message TrustStatusCounts {
  uint64 active = 1;
  uint64 revoked = 2;
  reserved 3;
  reserved "unknown";
}

message ConnectivityStatusCounts {
  uint64 online = 1;
  uint64 offline = 2;
}

message ConfigStateCounts {
  reserved 1, 2, 3, 4;
  reserved "effective", "in_progress", "failed", "drift_or_conflict";
  uint64 unassigned = 5;
  uint64 converged = 6;
  uint64 pending = 7;
  uint64 error = 8;
}

message LifecycleSummary {
  uint64 total_agents = 1;
  uint64 active_nodes = 2;
  uint64 recently_enrolled_24h = 3;
  TrustStatusCounts by_trust_status = 4;
}

message ConnectivitySummary {
  ConnectivityStatusCounts by_status = 1;
  double online_rate = 2; // Rounded to 4 decimal places (0 when ACTIVE == 0)
  uint64 stale_24h = 3;
}

message ConfigurationSummary {
  ConfigStateCounts by_state = 1;
}

message GetInventorySummaryResponse {
  google.protobuf.Timestamp generated_at = 1;
  reserved 2, 3, 4, 5, 6, 7, 8, 9, 10;
  LifecycleSummary lifecycle = 11;
  ConnectivitySummary connectivity = 12;
  ConfigurationSummary configuration = 13;
}
```

---

## 2. Shared gRPC Contract & OpenAPI (`AR-IMMS/shared-docs` + `core-backend/api/v1/agent-enrollment.yaml`)

1. **`docs/shared/contracts/fleet-management/grpc-contract-v1.md`:**
   - `GetInventorySummary` is read-only (`UNAVAILABLE` retryable, 5s default deadline, mTLS + `x-request-id`).
   - Core invariants validated fail-closed (`502 FLEET_INVALID_RESPONSE` if violated):
     - `lifecycle.by_trust_status.active + lifecycle.by_trust_status.revoked == lifecycle.total_agents`
     - `connectivity.by_status.online + connectivity.by_status.offline == lifecycle.by_trust_status.active`
     - `configuration.by_state.converged + pending + error + unassigned == lifecycle.by_trust_status.active`
     - `lifecycle.active_nodes <= lifecycle.by_trust_status.active`, `connectivity.stale_24h <= connectivity.by_status.offline`, `lifecycle.recently_enrolled_24h <= lifecycle.total_agents`, and `connectivity.online_rate` matches `round_4dp(ONLINE / ACTIVE)`.
2. **`GET /api/v1/fleet/agents/summary`** returns `{ generated_at, lifecycle { total_agents, active_nodes, recently_enrolled_24h, by_trust_status { ACTIVE, REVOKED } }, connectivity { by_status { ONLINE, OFFLINE }, online_rate, stale_24h }, configuration { by_state { CONVERGED, PENDING, ERROR, UNASSIGNED } } }`.

---

## 3. `fleet-manager` Implementation Requirements (Go + MongoDB)

- Single MongoDB `$facet` aggregation rooted in `identity_agents`; fails closed with `ErrEnrollmentConflict` if an agent has multiple `ACTIVE` enrollments or zero `ACTIVE`/`REVOKED` enrollments.
- `connectivity.by_status`: `ONLINE` if `last_seen_at > now - 90s` on active enrollment, else `OFFLINE`; `online_rate = round_4dp(ONLINE / ACTIVE)`.
- `connectivity.stale_24h`: subset of `OFFLINE` `ACTIVE` agents with `last_seen_at < now - 24h` (or missing/zero observation and `enrolled_at < now - 24h`).
- `configuration.by_state`: V2 `DeriveState()` values (`CONVERGED`, `PENDING`, `ERROR`) + `UNASSIGNED`.
