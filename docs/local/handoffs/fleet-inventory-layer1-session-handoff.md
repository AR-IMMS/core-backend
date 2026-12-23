# Session Handoff — Fleet Management 3-Layer Architecture (Layer 1, 2, 3)

## 1. Session Goal
- Chuẩn hóa Fleet Inventory Layer 1, dọn dead code, redesign bảng Inventory FE, merge Backend vào `dev`, và chốt roadmap Layer 2 & Layer 3.

## 2. Workspace & Immediate Next Step
- **Repo/Branch & Health:**
  - `AR-IMMS/fleet-manager` (`chore/deadcode-scanner-and-cleanup` @ `f8f388d`): PR [#30](https://github.com/AR-IMMS/fleet-manager/pull/30) → `dev` **MERGED** (CI 10/10 PASS). Local còn untracked UAT/local files + `internal/gen/arimms/` + `shared/infra` dirty.
  - `AR-IMMS/core-backend` (`dev` @ `dd66a78` chứa PR [#108](https://github.com/AR-IMMS/core-backend/pull/108) + [#107](https://github.com/AR-IMMS/core-backend/pull/107) **MERGED**). Branch hiện tại: `docs/fleet-inventory-layer1-handoff` (tách từ `origin/dev`). CI 5/6 PASS; `build-image` fail duy nhất 1 Trivy CVE của Debian 13 (`CVE-2026-146838`).
  - `AR-IMMS/shared-docs` (`feat/fleet-inventory-layer1-contract` @ `4a81254`): PR [#28](https://github.com/AR-IMMS/shared-docs/pull/28) → `main` **OPEN** (`CLEAN`).
  - `AR-IMMS/ar-imms-frontend` (`feat/fleet-inventory-table-redesign` @ `6af966c`): PR [#12](https://github.com/AR-IMMS/ar-imms-frontend/pull/12) → `feat/iam-contract-alignment` **OPEN** (Vercel Preview PASS; local `eslint`/`tsc`/`test:ticket`/`next build` & Playwright live PASS). Local `.env` trỏ `http://127.0.0.1:18080`.
- **Next Action:** Xác nhận với user để merge `shared-docs` PR [#28](https://github.com/AR-IMMS/shared-docs/pull/28) và `ar-imms-frontend` PR [#12](https://github.com/AR-IMMS/ar-imms-frontend/pull/12), chốt xử lý `CVE-2026-146838` ở `core-backend`, rồi triển khai **Layer 2** (Bulk Deployment `Resume`/`Cancel`, Policy `Dry-run`, `GET /fleet/agents/:agentId/operations`) và **Layer 3** polish.

## 3. Progress Snapshot (This Session)
- **Done:**
  - Audit nghiệp vụ Fleet Manager và thiết kế mô hình **3 lớp**: Layer 1 (3 trục vận hành lõi), Layer 2 (Jobs rời), Layer 3 (OpAMP & Runtime Diagnostics).
  - Setup static deadcode scanners (`deadcode`/`golangci-lint` ở Go; `knip`/`tsc` ở TS), dọn dead code low-risk, bổ sung unit tests ở `fleet-manager` và `core-backend`.
  - Triển khai trọn vẹn **Layer 1** trên `shared-docs`, `fleet-manager`, `core-backend`, `ar-imms-frontend` và merge toàn bộ Backend vào `dev` (`fleet-manager#30`, `core-backend#108` + `#107`).
- **In Progress:**
  - PR `shared-docs` [#28](https://github.com/AR-IMMS/shared-docs/pull/28) (`→ main`) và `ar-imms-frontend` [#12](https://github.com/AR-IMMS/ar-imms-frontend/pull/12) (`→ feat/iam-contract-alignment`) đang `OPEN`.
- **Blocked / Not Started:**
  - `core-backend` `build / build-image` fail Trivy scan (`CVE-2026-146838`, HIGH, unfixed trên `libc6 2.41-12+deb13u6`) — chờ user quyết định `.trivyignore.yaml` hay chờ Debian/Distroless patch.
  - **Layer 2** Day-2 gaps & **Layer 3** Diagnostics/UX/RBAC/DTO alignment chưa triển khai.

## 4. 3-Layer Architecture & Roadmap (Layer 1, 2, 3)

### Layer 1 — Operational Inventory (3 Core Axes) [DONE]
- **3 trục lõi trên `FleetAgentView`:**
  - `trust_status`: `ACTIVE | REVOKED` (gộp `TrustStatus` + `AssetAssociation` + `Credential` ở tầng API/UI).
  - `connectivity`: `ONLINE | OFFLINE` (90s window theo `last_seen_at`; bỏ `UNKNOWN` khỏi API/UI).
  - `config_state` (`UNASSIGNED | PENDING | CONVERGED | ERROR`) + `managed_by` (`POLICY | MANUAL | null`).
- **Endpoints:** `GET /api/v1/fleet/agents` (filters: `search`, `connectivity`, `config_state`, `managed_by`, `os`, `env`; thêm `collector_version`, `started_at`), `GET /api/v1/fleet/agents/summary` (`lifecycle.pending_invitations`), `GET /api/v1/fleet/invitations`.

### Layer 2 — Detached Jobs (Invitations, Deployments, Policies, Operations) [NEXT PHASE]
- **Invitations (`PENDING → REDEEMED | CANCELLED | EXPIRED`):** Đã đủ `GET /fleet/invitations`, `POST /fleet/invitations`, `DELETE /fleet/invitations/:invitationId`.
- **Bulk Deployments (`DeploymentStatus` & `TargetState`):**
  - Hiện có: `SCHEDULED`, `IN_PROGRESS`, `PAUSED`, `COMPLETED`, `COMPLETED_WITH_FAILURES`, `ROLLED_BACK`; target `QUEUED | DISPATCHED | SKIPPED`.
  - **Cần làm:** Thêm trạng thái `CANCELLED` + `POST /fleet/deployments/:deploymentId/resume` (từ `PAUSED`) + `POST /fleet/deployments/:deploymentId/cancel` (từ `SCHEDULED`/`PAUSED`/`IN_PROGRESS`, xử lý case mọi target đã `DISPATCHED`), và nối nút Resume/Cancel vào `deployment-detail-panel.tsx`.
- **Policies (`POST/GET/PATCH/DELETE /fleet/policies`):**
  - **Cần làm:** Thêm `POST /fleet/policies/dry-run` trả blast-radius preview (số máy khớp `selector_cel`, số máy bị ghi đè policy khác, số máy `MANUAL` bị skip) trước khi bật `enabled: true`; nối vào `policy-form-modal.tsx` / `policy-preview-pane.tsx`.
- **Operations (`RestartOperation`: `COLLECTOR_RESTART` | `BINARY_UPGRADE`):**
  - Hiện có: `PENDING → VERIFIED_HEALTHY | FAILED` (kiểm chứng `StartTimeUnixNano` mới + `Healthy=true` + version match / 30s bake; cooldown 60s/120s) qua `POST /fleet/agents/:agentId/restart` & `GET /fleet/operations/:operationId`.
  - **Cần làm:** Thêm `GET /fleet/agents/:agentId/operations` (tránh mất tiến độ khi F5 trình duyệt), `GET /fleet/package-releases` + bulk binary upgrade; giữ `DesiredPackage`/`DesiredDirective` làm chi tiết nội bộ `fleet-manager`.

### Layer 3 — OpAMP & Runtime Diagnostics (Debug & Governance Evidence) [PARTIAL / POLISH]
- **Nguyên tắc:** Hạ cấp toàn bộ `RemoteConfigStatus`, `desired_hash`/`applied_hash`/`effective_hash`, 12 component health, và error logs xuống tầng Diagnostics (5% thời gian debug) thay vì coi là state machine song song ở Inventory.
- **APIs hiện có:**
  - `GET /fleet/agents/:agentId/diagnostics` (`OverallHealthy`, `ComponentsHealth`, `ErrorLogs` redact 2 lớp, giới hạn `<=200` dòng / `<=128KB`).
  - `GET /fleet/agents/:agentId/runtime`, `POST /fleet/agents/:agentId/compatibility-check`, `POST /fleet/agents/:agentId/snapshots`, `POST /fleet/preview`, `GET /fleet/agents/:agentId/assignment`, `GET /fleet/audit-events`.
- **Cần hoàn thiện (Layer 3 & Cross-Cutting Quick Wins):**
  - **FE Agent Detail:** Cô lập raw OpAMP hashes/component health/logs vào `agent-diagnostics-tab.tsx`; làm gọn ngôn ngữ vận hành ở `agent-overview-tab.tsx`, `agent-config-tab.tsx`, `agent-convergence-stepper.tsx`, `agent-operation-banner.tsx`.
  - **DTO Drift & Validation:** Đồng bộ `max_items` / `timeout` / payload size giữa Core và Fleet; bổ sung `referenced_env_vars` vào response của `POST /fleet/revisions/validate`.
  - **Audit & RBAC & Bootstrap:** Bỏ hard-cap 100 dòng khi export NDJSON/CEF; gộp/chuẩn hóa audit action name cho `BINARY_UPGRADE` giữa Core & Fleet; mở `fleet:read` cho `TECHNICIAN` và `fleet:ops:execute` cho `OPERATOR`; thêm `uname -m` trong `install.sh` (hỗ trợ ARM64).

## 5. Locked Decisions & Constraints
- **3-Layer Separation:** Không xóa dữ liệu OpAMP; chỉ hạ cấp xuống Layer 3. Không thêm `collector_healthy` hay `tags` vào `FleetAgentView` Layer 1.
- **Keep Existing Duplicate APIs:** Giữ nguyên `templates/{id}/instantiate` vs `instantiate-bundle`, `audit-events?agent_id=` vs `agents/{id}/audit-events`, `assignment/rollback` vs `deployments/{id}/targets/{agentId}/rollback`, và `POST /asset-associations/{associationId}/unlink`.
- **Git & Quality Rules:** **KHÔNG BAO GIỜ** `--squash` merge (luôn `--merge` hoặc `--rebase`). Không tự ý sửa `.trivyignore.yaml` nếu user chưa duyệt. Trước khi commit/push `core-backend` bắt buộc chạy `node scripts/quality/check-architecture.mjs`, ESLint, Prettier, `tsc --noEmit`, Jest. Không stage `shared/infra`, `fleet-manager/internal/gen/arimms/`, `.scratch/`, hoặc script UAT local.
- **Windows Sandbox Pitfalls:** Dùng PowerShell 5.1 (không dùng `&&`/`||`). `pnpm` có thể lỗi `ERR_SQLITE_ERROR` trong sandbox → gọi `.\node_modules\.bin\*.cmd`. `fleet-grpc-client.tls.spec.ts`, `ticket-evidence.spec.ts`, git hooks (`lefthook`/`husky`), `git push`, `gh` cần `BypassSandbox: true`.

## 6. Session Analytics & Codebase Map
- **Layer 1 Files:**
  - `docs/shared/contracts/internal/proto/arimms/fleet/v1/fleet.proto` & `docs/shared/contracts/public-api/fleet-management-v1.openapi.yaml` → Contract Layer 1.
  - `fleet-manager/internal/contexts/identity/infrastructure/mongodb/installation_list.go`, `invitation_list.go`, `queries.go` & `delivery/grpc/handlers_agent_gate.go`, `handlers_invitation.go` → Enrichment 3 trục, filters, invitations.
  - `core-backend/src/modules/agent-management/presentation/fleet-enrollment/fleet-management.controllers.ts`, `fleet-invitation.controller.ts`, `fleet-query.dto.ts` & `infrastructure/fleet/fleet-installation.grpc-adapter.ts` → REST + gRPC adapter Layer 1.
  - `ar-imms-frontend/src/features/web-dashboard/fleet-management/components/inventory/fleet-inventory-view.tsx`, `fleet-inventory-table.tsx`, `fleet-pending-invitations-table.tsx` → UI Inventory 3 tabs.
- **Layer 2 Files:**
  - `fleet-manager/internal/contexts/rollout/domain/deployment.go`, `policy.go`, `policy_cel.go` & `application/usecase/deployment.go`, `policy.go`, `reconciler.go` → State machine Deployment, Policy CEL, reconciler.
  - `fleet-manager/internal/contexts/operations/domain/restart.go`, `package_release.go` & `application/usecase/restart_collector.go`, `upgrade_status.go` → `RestartOperation` & Mode B binary upgrade.
  - `core-backend/src/modules/agent-management/presentation/fleet-enrollment/fleet-rollout.controller.ts`, `fleet-operations.controller.ts` → REST routes Layer 2 (`deployments`, `policies`, `restart`).
  - `ar-imms-frontend/src/features/web-dashboard/fleet-management/components/deployments/deployment-detail-panel.tsx` & `policies/policy-form-modal.tsx`, `policy-preview-pane.tsx` → UI Layer 2.
- **Layer 3 Files:**
  - `fleet-manager/internal/contexts/operations/domain/diagnostics.go`, `snapshot.go` & `application/usecase/get_diagnostics.go`, `capture_snapshot.go`, `preview_processor.go` → Redaction 2 lớp (`<=200` lines / `<=128KB`), snapshot & live preview.
  - `core-backend/src/modules/agent-management/presentation/fleet-enrollment/fleet-runtime.controller.ts`, `fleet-operations.controller.ts`, `fleet-configuration.controller.ts` → Diagnostics, runtime, compatibility, validation, audit.
  - `core-backend/.trivyignore.yaml` & `core-backend/Dockerfile` → Pin `libc6=2.41-12+deb13u6` (`CVE-2026-146838`).
  - `ar-imms-frontend/src/features/web-dashboard/fleet-management/components/agent-detail/agent-diagnostics-tab.tsx`, `agent-overview-tab.tsx`, `agent-config-tab.tsx`, `agent-convergence-stepper.tsx` & `audit/fleet-audit-view.tsx` → UI Layer 3.

## 7. Feature Task Tree
- **Layer 1: Fleet Inventory (3-Axis Model & Invitations)**
  - [x] Contracts (`shared-docs`), Backend (`fleet-manager` + `core-backend` merged `dev`), Frontend redesign + Playwright
  - [-] Merge các PR còn lại
    - [ ] Merge `AR-IMMS/shared-docs` [#28](https://github.com/AR-IMMS/shared-docs/pull/28) → `main` (`--merge`)
    - [ ] Merge `AR-IMMS/ar-imms-frontend` [#12](https://github.com/AR-IMMS/ar-imms-frontend/pull/12) → `feat/iam-contract-alignment` (`--merge`)
- **Layer 2: Detached Jobs & Day-2 Lifecycle Controls**
  - [ ] Bulk Deployment `Resume` / `Cancel` (`PAUSED`, `SCHEDULED`, `IN_PROGRESS` + `CANCELLED`)
  - [ ] Policy `Dry-run` (`POST /fleet/policies/dry-run` + blast-radius UI preview)
  - [ ] Agent Operations list (`GET /fleet/agents/:agentId/operations`) + `package_releases` & bulk binary upgrade
- **Layer 3: Diagnostics, Governance & Quick Wins**
  - [ ] FE Agent Detail: cô lập raw OpAMP evidence vào Diagnostics tab, đơn giản hóa Overview/Config
  - [ ] Đồng bộ DTO drift Core ↔ Fleet + thêm `referenced_env_vars` vào `revisions/validate`
  - [ ] Sửa audit export cap (100 dòng), dedupe `BINARY_UPGRADE` audit, tinh chỉnh RBAC (`TECHNICIAN`/`OPERATOR`), `uname -m` trong `install.sh`
  - [ ] Xử lý `CVE-2026-146838` (`core-backend`) theo quyết định user
