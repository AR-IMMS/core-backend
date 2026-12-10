# FM11-B — Business durability

Status: implementation candidate; runtime acceptance pending.

## Ownership

Core owns business lifecycle/binding/audit; Fleet owns technical binding,
credentials and fenced enrollment gate; Restate owns execution/retry.
Mongo terminal outcome is immutable evidence, not another workflow engine.

## Changed components

```mermaid
classDiagram
  ChangeAssetMaintenanceStateUseCase --> NodeLifecycleOrchestrator
  ChangeAssetMaintenanceStateUseCase --> AgentBindingQueries
  ChangeAssetMaintenanceStateUseCase --> AssetStorePort
  NodeLifecycleOrchestrator --> NodeLifecycleOperationPort
  NodeLifecycleOrchestrator --> AgentNodeLifecycleCoordination
  NodeLifecycleOrchestrator --> UnitOfWorkPort
  MongoNodeLifecycleOperationStore ..|> NodeLifecycleOperationPort
  EnrollmentEventHandler --> SynchronizeFleetEnrollmentUseCase
  SynchronizeFleetEnrollmentUseCase --> BindingProjectionPort
  AgentUnlinkWorkflow --> TerminalUnlinkOutcomePort
  FleetOperationSubmissionService --> TerminalUnlinkOutcomePort
  MongoTerminalUnlinkOutcomeStore ..|> TerminalUnlinkOutcomePort
```

## Maintenance coordination

```mermaid
sequenceDiagram
  participant C as Core
  participant F as Fleet
  participant M as Core Mongo
  C->>M: Persist intent and original actor
  C->>F: Close gate with operation ID
  F-->>C: Version, previous state, exact binding snapshot
  C->>M: Persist gate snapshot
  C->>M: Transaction: compare binding, change Asset, append audit, record outcome and gate target
  alt Confirmed commit or recorded abort
    C->>F: Complete exact gate version with recorded target
    F-->>C: Acknowledge
    C->>M: Mark complete
  else Unknown outcome
    Note over C,F: Keep fence; recover journal before deciding
  end
```

- Existing telemetry and credentials are not changed by maintenance.
- Exact active technical/business generation must match, or both be absent.
- A rejected transition restores previous OPEN only if Core still eligible.
- Exit maintenance may open gate only after Core commits ACTIVE and placement exists.
- Retry uses original intent and original business audit actor; the authorized
  retry operator is used for Fleet coordination audit.
- Existing lifecycle retry API handles the persisted operation; no new UI API.

## Event replay and error policy

```mermaid
flowchart TD
  A[Authenticated event] --> B{Immutable identity valid?}
  B -->|No| C[Terminal identity mismatch]
  B -->|Yes| D{Exact recorded state}
  D -->|REVOKED| E[Historical no-op]
  D -->|BOUND and matching projection| F[No-op]
  D -->|Pending| G[Existing synchronization transaction]
  G -->|Transient error| H[Restate retry]
  H --> G
```

Only definitive immutable identity mismatch is terminal. Unknown projection or
business conflicts are not blindly converted to terminal failures. Existing
retry behavior remains for those cases; operator reconciliation is required
if retry cannot resolve them.

## Unlink outcome

```mermaid
sequenceDiagram
  participant W as Restate workflow
  participant F as Fleet
  participant C as Core business transaction
  participant M as Core outcome collection
  W->>F: Revoke exact generation
  W->>C: Finalize binding and audit
  W->>F: Complete fenced gate
  W->>M: Durable step: insert immutable terminal evidence
  M-->>W: Confirm exact outcome
  W->>W: Publish terminal workflow state
```

Collection: `agent_management_unlink_outcomes`, `_id` = deterministic unlink
operation ID. Duplicate/ambiguous insert is accepted only if evidence matches.
Do not apply TTL until a business retention policy is approved. Existing
retained workflow terminal states can be backfilled on read; already expired
legacy states cannot be reconstructed by this feature. Public enum unchanged.
Pause detection is not implemented in this candidate; no inferred pause from age.

## Rollout / verification gates

- Drain existing invocations before registering changed Restate handler code;
  new durable steps change journal ordering. Do not force deployment blindly.
- Run unit tests, Mongo integration tests and isolated durability fault tests.
- Verify B01–B20 with actual persisted state, including crash/ack loss,
  stale fencing, missing projection, maintenance concurrency and receipt retry.
- Keep unlink API disabled for preview until business durability is accepted.
- Normal stack smoke after fault tests; native telemetry belongs to D03.
- No retention-duration or Restate Admin access change is included here.

## Coordinated Cascade & Enrollment Self-Healing (ADR-003)

- `unmap`, `retire`, and `purge` use Optimistic Fast-Path when `Asset.agentId === null` and no active Core binding exists, bypassing the Fleet gate.
- When an active Fleet-managed Agent is linked, deterministic Asset preconditions and `FLEET_UNLINK_API_ENABLED=true` are validated fail-fast before creating a `PENDING_CASCADE` lifecycle journal entry and dispatching `AssetLifecycleCascadeWorkflow` under the single journal `operationId`.
- `AssetLifecycleCascadeWorkflow` acquires `CloseEnrollmentGate`, verifies the exact binding generation, dispatches `UnlinkInstallation`, finalizes Core binding + compare-generation clears `Asset.agentId`, applies the Asset mutation, and closes the gate (`CompleteEnrollmentGate`). Uncertain or failed Fleet steps park in `RECONCILE_HOLD` with the gate closed for forward retry/reconcile under the same `operationId`.
- `SynchronizeFleetEnrollmentUseCase` + `EnrollmentEventHandler` perform self-healing if an in-flight enrollment arrives for a `RETIRED`, `PURGED`, or `UNMAPPED` Asset: the binding is persisted without projecting `Asset.agentId` and `AgentUnlinkWorkflow` is automatically dispatched to revoke the zombie Agent (`MAINTENANCE` remains a conflict without auto-revocation).
