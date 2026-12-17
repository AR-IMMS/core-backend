# Agent Management

## 🚀 Quickstart (30-second Onboarding)

Run the Core API with `pnpm start:dev`, then use the invitation, bootstrap, revocation, and fleet management routes exposed under `AgentManagementModule`. The module is composed by `AgentManagementModule`; it is not started independently.

## 🗺️ Architecture Overview

Application use cases are grouped by enrollment, binding, revocation, and fleet operations responsibilities. Fleet contracts are mTLS gRPC ports under `application/ports/fleet` (plus outbox-backed async revocation via `FleetRevocationOutboxConsumer`); Core owns business eligibility and its `agent_management_fleet_bindings` projection, while Fleet owns invitations, enrollment state, credentials, and agent connectivity/rollouts.

## ⚡ Cheat Sheet

| Common Task                        | Service/Port to Inject                                      | Method/Usage                                                                                                                   |
| ---------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Request a Fleet invitation         | `RequestFleetInvitationUseCase`                             | `execute()` checks eligibility and local binding state, then creates a single-use Fleet invitation via gRPC.                   |
| Cancel a pending invitation        | `CancelFleetInvitationUseCase`                              | `execute()` cancels a pending Fleet invitation via gRPC.                                                                       |
| Handle enrollment completion       | `HandleEnrollmentCompletedUseCase`                          | Atomically persists the active binding, updates the Asset agent projection, and appends an audit fact.                         |
| Unlink / revoke a node agent       | `UnlinkAgentBindingUseCase` / `AGENT_BINDING_COMMANDS_PORT` | Revokes active bindings in a local MongoDB tx and appends `FleetAgentRevokedFact` to `platform_outbox`.                        |
| Read business eligibility          | `NodeEligibilityPort`                                       | `getEligibility(nodeId)` delegates to Asset & Topology's public query.                                                         |
| Read/write Core binding projection | `BindingProjectionPort`                                     | `hasActiveForNode()`, `findActiveForNode()`, `upsert()`, `findByBindingId()`, and `revokeActive()` manage the Core projection. |

## ⚙️ Configuration Reference

Values are read by `FleetManagerAdapterModule` and validated by `src/platform/config/env.schema.ts`.

| Property                                                     | Type                       | Default  | Required          | Description                                                                          |
| ------------------------------------------------------------ | -------------------------- | -------- | ----------------- | ------------------------------------------------------------------------------------ |
| `FLEET_MANAGER_GRPC_TARGET`                                  | `host:port`                | unset    | No                | When set, enables Fleet mTLS gRPC adapters; when unset, disabled ports are provided. |
| `FLEET_CLIENT_CERTIFICATE` / `FLEET_CLIENT_CERTIFICATE_FILE` | PEM string / file path     | none     | With Fleet target | Client certificate, supplied inline or by file.                                      |
| `FLEET_CLIENT_KEY` / `FLEET_CLIENT_KEY_FILE`                 | PEM string / file path     | none     | With Fleet target | Client private key, supplied inline or by file.                                      |
| `FLEET_CA_CERTIFICATE` / `FLEET_CA_CERTIFICATE_FILE`         | PEM string / file path     | optional | No                | Optional CA certificate, inline or by file.                                          |
| `FLEET_REQUEST_TIMEOUT_MS`                                   | positive integer           | `5000`   | No                | Fleet gRPC request deadline in milliseconds.                                         |
| `FLEET_MAX_RETRIES`                                          | integer, 0–5               | `2`      | No                | Maximum retry count.                                                                 |
| `FLEET_MAX_RETRY_DELAY_MS`                                   | positive integer, max 5000 | `1000`   | No                | Maximum delay between retries.                                                       |

## ⚠️ Gotchas & Pitfalls

- Asset & Topology owns Asset/Node state and eligibility. Agent Management consumes its public contract and exports binding queries (`AGENT_BINDING_QUERIES_PORT`) and transactional revocation commands (`AGENT_BINDING_COMMANDS_PORT`).
- Core's Mongo stores contain only the minimal binding projection (`agent_management_fleet_bindings`). Fleet remains authoritative for technical installation identity, credentials, invitations, enrollment, authorization, and runtime state.
- Enrollment, inventory, configuration, rollout, and operations routes enforce fine-grained `fleet:*` permissions (`fleet:read`, `fleet:rollout:execute`, `fleet:ops:execute`, `fleet:config:write`, `fleet:policy:write`).
- Historical migration entries for removed legacy collections remain ordered and registered; they do not indicate active Core-owned Agent stores.

## Module layout

```text
application/
├── enrollment/  # Request/cancel invitation and enrollment completion handling
├── binding/     # Core business binding projection port
├── revocation/  # Outbox consumer invoking Fleet RevokeAgent gRPC
├── unlink/      # Transactional UnlinkAgentBindingUseCase + FleetAgentRevokedFact emission
└── ports/       # Core eligibility port and Fleet external contracts
```

There are no Agent Management domain entities, value objects, or domain policies.
