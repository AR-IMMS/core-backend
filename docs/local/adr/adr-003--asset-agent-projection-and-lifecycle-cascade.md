# ADR-003: Asset.agentId Projection, Coordinated Lifecycle Cascade & Enrollment Self-Healing

- **Status:** Accepted and implemented in `core-backend`
- **Date:** 2026-12-10
- **Context:** [`asset-agent-inventory-investigation.md`](../architecture/agent-management/asset-agent-inventory-investigation.md)

## Decisions

1. **Business Rule Change (Cascade Unlink):**
   - `unmap` (`DELETE /api/v1/asset-topology/assets/{asset_id}/placement`), `retire` (`POST /api/v1/asset-topology/assets/{asset_id}/retire`), and `purge` (`DELETE /api/v1/asset-topology/assets/{asset_id}/purge`) all automatically cascade-unlink an active Fleet-managed Agent if one is linked.
   - Deterministic preconditions (active placement for `unmap` and `retire`; maintenance, active placement, active QR mapping, and pending lifecycle operations for `purge`) are validated fail-fast **before** triggering irreversible Fleet unlink.
   - Topology purge (`site`, `room`, `rack`) remains strictly non-cascading.

2. **`Asset.agentId` Projection Scope & Compare-Generation Guard:**
   - `asset_topology_assets` persists nullable `agentId` and `agentBindingGeneration` (alongside monotonic `agentBindingRevision`) for Fleet-managed Agents only (excluding legacy Core-managed bindings).
   - `agent_management_fleet_bindings` remains the authoritative history and generation store.
   - Every write/clear to `Asset.agentId` happens inside the **same MongoDB transaction** (`UnitOfWorkContext`) as `agent_management_fleet_bindings` via `ASSET_TOPOLOGY_AGENT_PROJECTION_PORT`.
   - Clearing `Asset.agentId` uses an exact `{ id: assetId, agentId, agentBindingGeneration }` compare-generation filter so a delayed unlink never erases a newer re-enrollment generation.
   - Existing active bindings are backfilled by migration `20261210T000100Z_asset_agent_id_projection` and repairable via `pnpm asset-topology:reconcile-agent-projection [--apply]`.

3. **Optimistic Fast-Path + Zombie Agent Self-Healing:**
   - When `Asset.agentId === null` and no active Core binding exists, `unmap`, `retire`, and `purge` bypass the Fleet enrollment gate and execute directly in a single Core MongoDB transaction (re-checking `agentId === null` and `!hasActiveBindingForNode` inside the transaction, falling back to Cascade if an enrollment raced concurrently).
   - To eliminate the Zombie Agent race condition, `SynchronizeFleetEnrollmentUseCase` + `EnrollmentEventHandler` (`FleetEnrollmentEvents`) check the resulting Asset state: if a `FleetEnrollmentEvents` callback arrives for an Asset that is already `RETIRED`, `PURGED`, or `UNMAPPED`, Core persists the binding without writing `Asset.agentId` and automatically dispatches `AgentUnlinkWorkflow` to revoke the Agent credential and disconnect OpAMP (`MAINTENANCE` remains a conflict without auto-revocation).

4. **Single-`operationId` Coordinated Cascade & Failure/Auth Policy:**
   - Rather than nesting `NodeLifecycleOrchestrator` (gRPC gate) and `AgentUnlinkWorkflow` (Restate gate), active-Agent cascades create one `PENDING_CASCADE` journal entry and run under `AssetLifecycleCascadeWorkflow` (a private Restate Virtual Object keyed by the lifecycle journal `operationId`) calling `FleetIdentityLifecycle` (`CloseEnrollmentGate` -> `UnlinkInstallation` -> `FinalizeAgentUnlinkUseCase` -> `ApplyAssetMutation` -> `CompleteEnrollmentGate`).
   - Fail-fast: `FLEET_UNLINK_API_ENABLED=false` (when an active Agent is present) and deterministic preconditions reject immediately before creating a journal entry or closing any gate.
   - Uncertain/timeout: Fleet timeout or unknown outcome after `UnlinkInstallation` dispatch parks the journal in `RECONCILE_HOLD` (gate stays closed) for forward Restate retry or operator `/retry` using the same `operationId`.
   - Authorization: Asset lifecycle operators (`asset:manage` + IT Admin) trigger the cascade cleanly without requiring a separate `fleet:ops:execute` grant; `ActorId` and `RequestId` are audited on both the unlink and Asset Audit Facts.

## Companion `shared-docs` Updates Required

Because `docs/shared` is an external Git submodule (`AR-IMMS/shared-docs`), apply the matching business-rule and contract updates in `shared-docs`:
1. `docs/shared/business/01-infrastructure-asset-management.md`: update `BR-10`, `BR-11`, `§9.2`, and `§9.3` to allow automatic Fleet Agent cascade-unlink on `unmap`, `retire`, and `purge`.
2. `docs/shared/business/02-agent-registration-management.md`: update `BR-11`, `AC-14`, and `§8` to reflect that unmapping a Node cascades Agent unlink.
3. `docs/shared/contracts/openapi/asset-topology.openapi.yaml`: sync `Asset` / `AssetReference` `agent_id`, list query filters (`agent_id`, `has_agent`), and `202`/`503` cascade responses with `api/v1/asset-topology.yaml`.
