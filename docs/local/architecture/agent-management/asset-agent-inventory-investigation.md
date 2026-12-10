# Architectural investigation

## Key findings

1. **`Asset` has no `agentId`.** Core already stores the current Asset–Agent relationship in `agent_management_fleet_bindings`; Fleet owns technical Agent identity and enrollment. A persisted `Asset.agentId` would be a second representation of that relationship, not a new authority.  
   Sources: [`asset.schema.ts:28-65`](../../../../src/modules/asset-topology/infrastructure/mongodb/asset.schema.ts#L28-L65), [`fleet-binding-projection.migration.ts:13-35`](../../../../src/modules/agent-management/infrastructure/mongodb/migrations/fleet-binding-projection.migration.ts#L13-L35), [`agent-management` README:40-41](../../../../src/modules/agent-management/README.md#L40-L41).

2. **The requested cascade changes existing business rules.** Unmap currently preserves the binding; retire requires it already removed; purge explicitly does not cascade. The updated shared business documentation likewise permits a binding to survive unmap. These rules need an explicit product decision and corresponding contract/spec changes.  
   Sources: [`spec-004:137-141,155-165`](../../specs/spec-004--asset-topology-module.md#L137-L165), [`02-agent-registration-management.md:32-36`](../../../shared/business/02-agent-registration-management.md#L32-L36).

3. **“No Agent” is not necessarily safe to bypass Fleet.** The existing gate also fences invitation creation and exchange. A Core projection with no active binding does not prove there is no pending invitation, in-flight enrollment, or unsynchronized Fleet binding. Bypassing the gate on that observation alone creates a race.  
   Sources: [`fleet.proto:35-48`](../../../shared/contracts/fleet-management/proto/arimms/fleet/v1/fleet.proto#L35-L48), [`fleet-manager-core-integration-design.md:58-68`](../fleet-manager-core-integration-design.md#L58-L68).

4. **The full inventory summary is not computable accurately from Core’s current persisted data or its checked-in generated gRPC clients.** A Fleet aggregate RPC is the preferred boundary, subject to verifying Fleet’s actual persistence and indexes. The newly pulled shared contract describes more fields than Core’s currently generated `AgentView`; it is not proof those fields are currently available through Core.  
   Sources: [`fleet-identity-inventory-v1.openapi.yaml:382-416`](../../../shared/contracts/openapi/fleet-identity-inventory-v1.openapi.yaml#L382-L416), [`src/generated/.../fleet.ts:243-270`](../../../../src/generated/arimms/fleet/v1/fleet.ts#L243-L270).

## Dependency and state-transition graph

Solid arrows show current components and flows; labels marked **proposed** show the requested changes.

```mermaid
flowchart TD
  UI[Human client] --> AC[Asset controllers]
  UI --> FC[Fleet inventory and association controllers]

  AC --> LC[NodeLifecycleOrchestrator<br/>unmap and retire]
  AC --> PC[PurgeAssetUseCase]
  LC --> LJ[(Node lifecycle journal)]
  LC --> G[Fleet enrollment gate<br/>close and complete via gRPC]
  PC --> CB[(Core binding projection)]
  LC --> CB
  LC --> AS[(asset_topology_assets)]
  LC --> PL[(asset_topology_asset_locations)]

  EV[FleetEnrollmentEvents<br/>Restate handler] --> SY[SynchronizeFleetEnrollmentUseCase]
  SY --> CB
  SY -. proposed transactional projection .-> AS
  CB --> BR{Proposed lifecycle decision}
  BR -->|Active Agent| UW[AgentUnlinkWorkflow<br/>Restate]
  BR -->|No known Agent| SAFE{Fleet enrollment<br/>fenced or impossible?}
  SAFE -->|Yes| MUT[Apply Asset operation]
  SAFE -->|No or unknown| HOLD[Keep operation pending<br/>or reject safely]
  UW --> FG[Fleet lifecycle service<br/>gate and technical unlink]
  FG --> FIN[FinalizeAgentUnlinkUseCase]
  FIN --> CB
  FIN -. proposed compare-generation clear .-> AS
  FIN --> OUT[(Terminal unlink outcomes)]
  OUT -->|Confirmed success| MUT
  MUT --> AS
  MUT --> PL
  UW -->|Unknown result or conflict| REC[Retry or reconcile<br/>keep fence when outcome uncertain]
  REC --> UW
  G -->|Failure or unknown outcome| LJ
  LJ -->|Operator retry| LC

  FC --> Q[FleetInstallationQueries<br/>and Fleet adapters]
  Q --> FLEET[Fleet registry and configuration]
  Q --> CB
  FLEET -. proposed aggregate RPC .-> SUM[Agent Inventory Summary API]
  SUM --> UI
```

**Important coordination constraint:** the existing lifecycle orchestrator and `AgentUnlinkWorkflow` each acquire a Fleet gate under their own operation identity. Calling the unlink workflow while the lifecycle operation already owns that gate is not automatically safe; a cascade needs one coordinated fencing/ownership protocol rather than nesting the existing flows blindly.

## Nodes, edges, and blast radius

### Current data and write paths

| Node or touchpoint | Current role |
|---|---|
| `asset_topology_assets` | Asset identity, lifecycle and metadata; no Agent ID. Asset persistence does not maintain an Agent association. |
| `asset_topology_asset_locations` | Placement history, separate from Asset lifecycle and Agent binding. |
| `agent_management_fleet_bindings` | Core’s current and historical Fleet association projection. Partial unique indexes enforce at most one **active** binding per Node and per installation. |
| `SynchronizeFleetEnrollmentUseCase` | After Fleet enrollment, verifies the exact Fleet generation and writes the Core binding, operation state and audit transactionally. Also handles replay and verified backfill. |
| `FleetEnrollmentEvents` handler | Asynchronous entry point into enrollment synchronization. |
| `AgentUnlinkWorkflow` and `FinalizeAgentUnlinkUseCase` | Fence and revoke the exact Fleet generation, then revoke the corresponding Core association and audit it. |
| `FleetInstallationController` / `FleetBindingController` | Agent inventory reads and association list/get/unlink. I found no independent manual Asset–Agent associate/disassociate write endpoint. |
| Fleet gRPC and Restate adapters | gRPC covers registry queries and enrollment-gate operations; Restate is the durable transport for asynchronous unlink. |

Sources: [`asset.schema.ts`](../../../../src/modules/asset-topology/infrastructure/mongodb/asset.schema.ts#L28-L82), [`asset-placement.schema.ts`](../../../../src/modules/asset-topology/infrastructure/mongodb/asset-placement.schema.ts#L3-L29), [`synchronize-fleet-enrollment.use-case.ts`](../../../../src/modules/agent-management/application/enrollment/synchronize-fleet-enrollment.use-case.ts#L178-L305), [`fleet-management.controllers.ts`](../../../../src/modules/agent-management/presentation/fleet-enrollment/fleet-management.controllers.ts#L50-L155), [`agent-unlink.workflow.ts`](../../../../src/modules/agent-management/presentation/restate/agent-unlink.workflow.ts#L178-L297).

### If `agentId` is persisted on Asset

The affected write and recovery paths include:

- Successful enrollment **and re-enrollment**, including event replay and verified binding backfill.
- Successful unlink finalization, including retries after technical revocation.
- Existing records: backfill and reconciliation against the current association projection.
- Any future manual association/disassociation operation. None was found today.
- Legacy Core-owned binding paths must also be assessed if the field is intended to cover **all** Agents, rather than only the Fleet cohort.

The field must not replace the association’s generation identity. A stable Agent ID can be reused during re-enrollment; a delayed unlink that clears only by `agentId` could erase a newer binding of the same Agent. Clear/update against the **exact binding generation**, in the same Core transaction as the authoritative association change, and retain history in the association store.

The current model is **one active Agent per Node and one active Node per installation**, not unrestricted active 1-N. A scalar field is compatible with that present invariant, but would constrain a future multi-Agent-per-Asset model. Historical associations are already 1-N and must not be collapsed into the scalar. See [`binding.types.ts`](../../../../src/modules/agent-management/application/binding/binding.types.ts#L1-L56) and [`fleet-binding-projection.migration.ts`](../../../../src/modules/agent-management/infrastructure/mongodb/migrations/fleet-binding-projection.migration.ts#L13-L35).

**Recommendation:** if the requirement is to expose the linked Agent in Asset responses, prefer a composed read through a public Agent Management contract. Persist `agentId` only if there is a demonstrated query or indexing need that justifies projection maintenance and reconciliation.

## Lifecycle cascade and failures

### Current behavior

- **Unmap:** closes the active placement and writes audit; it does **not** unlink the Agent. It goes through `NodeLifecycleOrchestrator` and the Fleet enrollment gate. [`asset-placement-management.use-case.ts:156-197`](../../../../src/modules/asset-topology/application/placements/asset-placement-management.use-case.ts#L156-L197)
- **Retire:** goes through that orchestrator and rejects active Fleet/Core binding and active placement; it does not unlink or unmap automatically. [`retire-asset.use-case.ts:49-103`](../../../../src/modules/asset-topology/application/assets/retire-asset.use-case.ts#L49-L103)
- **Delete:** the Asset operation is explicit **purge**. It is a direct Core transaction, does not acquire the Fleet gate, and rejects active binding, placement, QR mapping, pending lifecycle operation, or maintenance. Prior retirement is not required. [`purge-asset.use-case.ts:53-108`](../../../../src/modules/asset-topology/application/assets/purge-asset.use-case.ts#L53-L108)

### Failure states and recovery

| Situation | Current behavior / implication for a proposed cascade |
|---|---|
| Lifecycle gate fails or times out | The lifecycle journal can remain pending; Core exposes pending-operation listing and retry by operation ID. An unknown commit outcome keeps the fence rather than assuming rollback. [`node-lifecycle-orchestrator.ts`](../../../../src/modules/asset-topology/application/lifecycle/node-lifecycle-orchestrator.ts#L162-L226), [`node-lifecycle-operation.controller.ts`](../../../../src/modules/asset-topology/presentation/assets/node-lifecycle-operation.controller.ts#L44-L103) |
| Fleet gate succeeds, technical unlink outcome is uncertain | The workflow deliberately does **not** reopen the gate after dispatch on an uncertain revoke. Transient errors retry through Restate; terminal or malformed outcomes require reconciliation. [`agent-unlink.workflow.ts:238-259`](../../../../src/modules/agent-management/presentation/restate/agent-unlink.workflow.ts#L238-L259) |
| Fleet revoke succeeds, Core finalization or gate completion fails | Fleet and Core can temporarily disagree, or Core can be finalized while gate release is unconfirmed. Resume the same durable operation and reconcile the exact generation; do not start a fresh unlink or claim the Asset operation completed. |
| `FLEET_UNLINK_API_ENABLED=false` | Unlink **submission** is disabled; it defaults to false. Existing Asset operations are not currently chained to unlink, so there is no current cascade state to report. A new cascade must explicitly reject before irreversible work, or journal a recoverable pending intent; it must not silently perform the Asset operation as though unlink succeeded. [`env.schema.ts`](../../../../src/platform/config/env.schema.ts#L173-L180), [`restate-fleet-operation.adapter.ts`](../../../../src/modules/agent-management/infrastructure/restate/restate-fleet-operation.adapter.ts#L26-L38) |
| Fleet endpoint is not configured | This is a distinct, explicitly legacy-only mode: its gate returns a synthetic empty snapshot and completion is a no-op. It is not equivalent to a configured Fleet service being unavailable. Legacy bindings still need their own handling. [`disabled-fleet-ports.ts:19-46`](../../../../src/modules/agent-management/infrastructure/fleet/disabled-fleet-ports.ts#L19-L46) |

**Recommended cascade:** journal one business intent; fence enrollment; compare the authoritative Fleet snapshot with Core’s exact association generation; unlink if present; confirm technical and Core outcomes; then apply the Asset operation and complete the fence with a state appropriate to the resulting Asset. Reuse the same operation identity on retries. If the unlink may have occurred, reconcile forward instead of compensating by reopening the gate.

This also requires a product decision on **partial success**: an unlink can be irreversible while the later Asset operation fails a placement, QR, or other precondition. Validate deterministic Asset preconditions before unlink where possible, but retain a durable recovery path for races and later failures.

## Agent Inventory Summary: data boundary

| Required input | What is available today | Consequence |
|---|---|---|
| Agent and trust status | Fleet’s current generated `ListAgents` provides one representative per Agent and `ACTIVE`, `REVOKED`, or `UNKNOWN` trust status. Core’s association projection is not a complete authoritative Fleet registry. | `total_agents` and trust-based `by_status` can be computed by paging Fleet, but “status” must be defined. |
| Connectivity | The checked-in Core runtime client exposes per-Agent `live`; the generated inventory `AgentView` has no connectivity field. The newly pulled shared proto describes inventory connectivity, but Core’s generated client has not incorporated it. | Current Core aggregation would require per-Agent calls for a live approximation; do not equate missing data with offline. |
| `last_seen_at` | The newly pulled shared proto and OpenAPI describe it; Core’s checked-in generated `AgentView` does not expose it. | Exact 24-hour staleness is not available from the current Core client. The presence of a contract field does not establish Fleet server deployment or persistence. |
| `enrolled_at` | The newly pulled shared OpenAPI lists it, but the inspected shared `AgentView` proto and current generated Core client do not. Core binding `createdAt` is synchronization time, not necessarily Fleet enrollment time. | Do not use Core projection creation time as an exact enrollment timestamp. |
| `node_id` | Available in Fleet’s representative Agent view and in Core’s binding projection. | `COUNT(DISTINCT node_id)` for Fleet `ACTIVE` Agents is possible by paging Fleet; Core-only counts can lag or omit Fleet Agents. |
| Config state | Per-Agent Fleet `GetAssignment` exposes the requested state vocabulary; no fleet-wide assignment aggregate/list RPC was found in the checked-in generated rollout service. | Per-Agent fan-out is possible for some counts, but missing assignments and unknown states need defined semantics. |

Sources: [`fleet.proto:143-175,244-282`](../../../shared/contracts/fleet-management/proto/arimms/fleet/v1/fleet.proto#L143-L175), [`fleet-identity-inventory-v1.openapi.yaml:382-416`](../../../shared/contracts/openapi/fleet-identity-inventory-v1.openapi.yaml#L382-L416), [`generated Fleet client:243-270`](../../../../src/generated/arimms/fleet/v1/fleet.ts#L243-L270), [`rollout.ts`](../../../../src/generated-fleet/fleet/rollout/v1/rollout.ts#L251-L286), [`synchronize-fleet-enrollment.use-case.ts:271`](../../../../src/modules/agent-management/application/enrollment/synchronize-fleet-enrollment.use-case.ts#L271).

**Performance and contract trade-off:** Core-side paging needs at least `ceil(N/50)` inventory requests and potentially one runtime and one assignment request per Agent. The cursor contract does not establish a snapshot, so a result can mix times during concurrent changes. A Fleet-owned aggregate RPC avoids that fan-out and keeps Fleet data ownership intact; it needs an explicit contract for time, filters, unknowns, definitions, and consistency. An event-fed Core read model is another option for frequent dashboard reads, but requires complete event coverage, bootstrap, reconciliation, and an accepted freshness lag.

The local `fleet-manager` workspace was not available at the path used by this repository’s proto-generation script, so Fleet’s actual storage, indexes, server implementation, and deployed contract version remain **unverified**.

## Feasibility, risks, and recommended approach

| Requirement | Feasibility | Principal risks | Recommended approach |
|---|---|---|---|
| 1. `Asset.agentId` | Feasible as a read-time field or persisted projection. | Duplicate source of truth; stale data during asynchronous synchronization; incorrect clearing after re-enrollment; scalar constrains future cardinality. | Prefer a composed read. If persistence is required, retain association authority, update transactionally by exact generation, and backfill/reconcile both Fleet and any in-scope legacy bindings. |
| 2. Cascade on unmap/retire/delete | Feasible, but requires durable cross-service orchestration and revised business contracts. | Existing rules prohibit or do not perform cascade; no-Agent bypass races enrollment; two workflows independently own gates; irreversible unlink can precede a failed Asset mutation. | One journaled orchestration and fencing protocol; verify both Fleet and Core state, unlink exact generation when present, then mutate Asset. Fail closed or reconcile on uncertainty. |
| 3. Inventory summary | Partially possible with current Fleet queries; full exact result is not available through Core’s current client. | Missing timestamps, N+1 calls, mixed-time pagination, unclear status/unknown semantics, contract-version mismatch. | Add a Fleet aggregate RPC behind an Agent Management port and expose a Core REST endpoint; define metric semantics and freshness first. Verify Fleet storage and indexes before committing to the implementation. |

## Decisions needed before an implementation plan

1. **Business rule change:** Should unmap always unlink, despite today’s documented rule that an unmapped Node may retain its binding? Should retirement and purge also unlink automatically rather than reject? Does purge still require placement and QR preconditions?
2. **Meaning of delete:** Confirm that the target is the existing permanent `/purge` operation, not retirement or a new soft-delete operation.
3. **No-Agent branch:** May the operation bypass Fleet only when Fleet enrollment is provably disabled/irrelevant, rather than merely when Core has no active binding? Otherwise, how should the enrollment race be accepted or prevented?
4. **Scope of `agentId`:** Is the goal an Asset API response field or a physically persisted/indexed schema field? Must it include legacy Core-managed Agents as well as Fleet-managed Agents?
5. **Failure and authorization policy:** If Fleet unlink is disabled or unavailable, should the request fail immediately or return a pending operation? May an Asset operator trigger Agent credential revocation, or must they also have Agent-management permission? Is unlink-then-Asset-failure an acceptable partial outcome?
6. **Summary population and semantics:** Does `by_status` mean Fleet trust status? Are revoked, unknown, legacy, unassigned, and missing-config Agents included in totals and each metric? What is the denominator and zero-denominator value for `active_online_rate`?
7. **Time and config definitions:** What counts as stale when `last_seen_at` is missing; does “recently enrolled” mean the latest enrollment or first registration; and how should absent/unknown config assignments be represented? Must config buckets sum to `total_agents`?
8. **Consistency and delivery:** Is an on-demand Fleet snapshot required, or is an eventually consistent cached summary acceptable? What freshness and expected fleet size should guide the RPC and indexing design?

## Contract-status clarification

The newly pulled shared gRPC behavioral contract labels the inventory extension **proposed**; its connectivity and `last_seen_at` fields must not be assumed deployed. It also describes pagination as live rather than snapshot-isolated. See [`grpc-contract-v1.md:150-154`](../../../shared/contracts/fleet-management/grpc-contract-v1.md#L150-L154).

There is also a contract discrepancy relevant to summary totals: the shared OpenAPI requires `node_id` and lists `ACTIVE`/`REVOKED`, while the current generated gRPC model supports `UNKNOWN` Agents without a Node. Reconcile these before defining the population and unknown buckets.
