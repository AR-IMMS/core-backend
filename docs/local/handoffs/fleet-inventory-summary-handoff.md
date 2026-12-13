# Handoff Specification: Fleet Agent Inventory Summary (`GetInventorySummary`)

- **Date:** 2026-12-10
- **Owner Boundary:** `shared-docs` (`fleet.proto`, `grpc-contract-v1.md`, `fleet-identity-inventory-v1.openapi.yaml`) + `fleet-manager` (Go) + `core-backend` (`GET /api/v1/fleet/agents/summary`)

---

## 1. Shared Proto Addition (`docs/shared/contracts/fleet-management/proto/arimms/fleet/v1/fleet.proto`)

Add `GetInventorySummary` to `arimms.fleet.v1.FleetService`:

```protobuf
service FleetService {
  // ... existing 8 RPCs ...
  rpc GetInventorySummary(GetInventorySummaryRequest) returns (GetInventorySummaryResponse);
}

message GetInventorySummaryRequest {}

message TrustStatusCounts {
  uint64 active = 1;
  uint64 revoked = 2;
  uint64 unknown = 3;
}

> **V2 Alignment:** Core's Rollout V2 contract uses three assignment states:
> `PENDING`, `CONVERGED`, and `ERROR` (plus `UNSPECIFIED`). In `ConfigStateCounts`,
> `fleet-manager` maps V2 states into the five summary buckets:
> `CONVERGED` -> `effective`, `PENDING` -> `in_progress`, `ERROR` -> `failed`,
> `0` (or Fleet conflict indicator) -> `drift_or_conflict`, and absent/`UNSPECIFIED` -> `unassigned`.
> The V1 8-state names (`DESIRED`, `RECEIVED`, `APPLYING`, `APPLIED`, `CONFLICT`,
> `DRIFT_RECONCILE_HALTED`) shown in the historical comments below are superseded by V2.

message ConfigStateCounts {
  uint64 effective = 1;          // V2: CONVERGED
  uint64 in_progress = 2;        // V2: PENDING
  uint64 failed = 3;             // V2: ERROR
  uint64 drift_or_conflict = 4;  // Reserved / Fleet conflict bucket
  uint64 unassigned = 5;         // ACTIVE agents with no config assignment
}

message GetInventorySummaryResponse {
  google.protobuf.Timestamp generated_at = 1;
  uint64 total_agents = 2;
  uint64 active_nodes = 3;
  uint64 online_active_agents = 4;
  uint64 offline_active_agents = 5;
  uint64 unknown_connectivity_active_agents = 6;
  uint64 stale_agents_24h = 7;
  uint64 recently_enrolled_24h = 8;
  TrustStatusCounts by_status = 9;
  ConfigStateCounts by_config_state = 10;
}
```

> **Note:** `core-backend` already ships a matching protobuf wire codec in `src/modules/agent-management/infrastructure/fleet/fleet-inventory-summary.grpc-codec.ts` targeting `/arimms.fleet.v1.FleetService/GetInventorySummary`. Once `shared-docs` merges this proto change, run `buf generate` and `pnpm proto:check` in `core-backend`.

---

## 2. Shared gRPC Contract & OpenAPI Additions (`AR-IMMS/shared-docs`)

1. **`docs/shared/contracts/fleet-management/grpc-contract-v1.md`:**
   - Document `GetInventorySummary` as read-only (`UNAVAILABLE` retryable, 5s default deadline, mTLS + `x-request-id`).
   - Document invariants validated by `core-backend` (fail-closed `502 FLEET_INVALID_RESPONSE` if violated):
     - `by_status.active + by_status.revoked + by_status.unknown == total_agents`
     - `online_active_agents + offline_active_agents + unknown_connectivity_active_agents == by_status.active`
     - `sum(by_config_state.*) == by_status.active`
     - `active_nodes <= by_status.active`, `stale_agents_24h <= by_status.active`, `recently_enrolled_24h <= total_agents`.
   - Document `RESOURCE_EXHAUSTED` mapping (`503 FLEET_UNAVAILABLE`).
2. **`docs/shared/contracts/openapi/fleet-identity-inventory-v1.openapi.yaml`:**
   - Add `GET /api/v1/fleet/agents/summary` (`fleet:read`) matching `api/v1/agent-enrollment.yaml`.

---

## 3. `fleet-manager` Implementation Requirements (Go + MongoDB)

### 3.1 Exact Population & Metric Formulas
- **Scope:** Fleet-managed representative agent records only (Core legacy bindings do not live in Fleet).
- Capture one UTC timestamp `now := time.Now().UTC()`, set `generated_at = now`, and `cutoff24h := now.Add(-24 * time.Hour)`.
- `total_agents`: total count of representative agent records (`ACTIVE + REVOKED + UNKNOWN`).
- `by_status`: exact count per `TrustStatus` (`ACTIVE`, `REVOKED`, `UNKNOWN`).
- `active_nodes`: `COUNT(DISTINCT node_id)` where `trust_status == ACTIVE` and `node_id != ""`.
- **Connectivity (scoped to `ACTIVE` agents, joined against Fleet's live OpAMP/in-memory connectivity tracker with 90s silence expiry):**
  - `online_active_agents`: `ACTIVE` + `ONLINE`
  - `offline_active_agents`: `ACTIVE` + `OFFLINE`
  - `unknown_connectivity_active_agents`: `ACTIVE` + `UNKNOWN`
  - (`online + offline + unknown` MUST equal `by_status.active`; `core-backend` computes `active_online_rate = by_status.active > 0 ? online / by_status.active : 0`).
- `stale_agents_24h`: count of `ACTIVE` agents where:
  - `last_seen_at != nil && last_seen_at < cutoff24h`, **OR**
  - `last_seen_at == nil && enrolled_at != nil && enrolled_at < cutoff24h`.
- `recently_enrolled_24h`: count of Fleet-managed agents whose **latest** enrollment timestamp (`enrolled_at`) satisfies `enrolled_at >= cutoff24h`.
- `by_config_state` (scoped to `ACTIVE` agents; sum MUST equal `by_status.active`):
  - `effective`: V2 `CONVERGED`
  - `in_progress`: V2 `PENDING`
  - `failed`: V2 `ERROR`
  - `drift_or_conflict`: reserved / Fleet conflict bucket (0 under standard V2 3-state assignments)
  - `unassigned`: `ACTIVE` agents with no rollout assignment document (or `UNSPECIFIED`).

### 3.2 Persistence, Aggregation & Indexes
- Persist `enrolled_at` (latest enrollment completion timestamp) and `last_seen_at` on the representative agent document in Fleet MongoDB if not already stored.
- Use MongoDB `$facet` / aggregation pipelines (no per-agent N+1 RPC/DB calls) with indexes:
  - Agent collection: `{ trust_status: 1, last_seen_at: 1, enrolled_at: 1 }`, `{ trust_status: 1, node_id: 1 }`, `{ enrolled_at: 1 }`.
  - Rollout assignment collection: `{ agent_id: 1, state: 1 }`.
- Target latency: p99 `< 250ms` within Core's 5s gRPC deadline.

### 3.3 Required `fleet-manager` Verification Cases
1. Empty database returns all zeros and valid `generated_at` without error.
2. Exact 24h boundary tests (`last_seen_at` at `now - 23h59m` vs `now - 24h01m`; missing `last_seen_at` with `enrolled_at` at `now - 1h` vs `now - 25h`).
3. Re-enrollment updates `enrolled_at` to the latest enrollment timestamp and increments `recently_enrolled_24h`.
4. All V2 `AssignmentState` values (`PENDING`, `CONVERGED`, `ERROR`, `UNSPECIFIED`) plus absent assignment map into `by_config_state` summing to `by_status.active`.
5. `REVOKED` and `UNKNOWN` agents are excluded from `active_nodes`, `stale_agents_24h`, connectivity counts, and `by_config_state`.
