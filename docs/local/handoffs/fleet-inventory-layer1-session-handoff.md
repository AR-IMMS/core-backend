# Session Handoff — Fleet Inventory Layer 1, Deadcode Cleanup & Backend Merge

## 1. Session Goal
- Chuẩn hóa Fleet Inventory Layer 1, dọn dead code, redesign bảng Inventory FE và merge Backend vào `dev`.

## 2. Workspace & Immediate Next Step
- **Repo/Branch & Health:**
  - `AR-IMMS/fleet-manager` (`chore/deadcode-scanner-and-cleanup` @ `f8f388d`): PR [#30](https://github.com/AR-IMMS/fleet-manager/pull/30) → `dev` **MERGED** (CI 10/10 PASS). Local còn untracked UAT/local files + `internal/gen/arimms/` + `shared/infra` dirty (cố ý không commit).
  - `AR-IMMS/core-backend` (`chore/deadcode-scanner-and-cleanup` @ `0ee40c0` → PR [#108](https://github.com/AR-IMMS/core-backend/pull/108) **MERGED** vào `feat/maintenance-incident-ai-integration` → PR [#107](https://github.com/AR-IMMS/core-backend/pull/107) **MERGED** vào `dev` @ `dd66a78`). CI 5/6 PASS; `build-image` fail duy nhất 1 Trivy CVE của Debian 13 (`CVE-2026-146838`). Local còn `.scratch/`, `docs/local/*`, `shared/infra` dirty.
  - `AR-IMMS/shared-docs` (`feat/fleet-inventory-layer1-contract` @ `4a81254`): PR [#28](https://github.com/AR-IMMS/shared-docs/pull/28) → `main` **OPEN** (`CLEAN`).
  - `AR-IMMS/ar-imms-frontend` (`feat/fleet-inventory-table-redesign` @ `6af966c`): PR [#12](https://github.com/AR-IMMS/ar-imms-frontend/pull/12) → `feat/iam-contract-alignment` **OPEN** (Vercel Preview PASS; local `eslint`/`tsc`/`test:ticket`/`next build` PASS; Playwright live PASS). Local `.env` trỏ `http://127.0.0.1:18080`.
- **Next Action:** Xác nhận với user để merge `shared-docs` PR [#28](https://github.com/AR-IMMS/shared-docs/pull/28) (`--merge`) và `ar-imms-frontend` PR [#12](https://github.com/AR-IMMS/ar-imms-frontend/pull/12) (`--merge`), đồng thời chốt xử lý `CVE-2026-146838` ở `core-backend` trước khi chuyển sang Bước 2 (Bulk Deployment `Resume`/`Cancel`).

## 3. Progress Snapshot (This Session)
- **Done:**
  - Audit nghiệp vụ Fleet Manager, chốt kiến trúc 3 lớp (Layer 1: 3 trục vận hành lõi; Layer 2: Jobs rời; Layer 3: OpAMP Diagnostics).
  - Setup static deadcode scanners (`deadcode`/`golangci-lint` ở Go; `knip`/`tsc` ở TS), dọn dead code low-risk và bổ sung unit tests ở cả `fleet-manager` và `core-backend`.
  - Triển khai trọn vẹn Layer 1 Fleet Inventory trên `shared-docs`, `fleet-manager`, `core-backend`: thêm `collector_version`, `started_at`, filter `search`/`connectivity`/`config_state`/`managed_by`/`os`/`env`, `lifecycle.pending_invitations`, và `GET /api/v1/fleet/invitations`.
  - Sửa bug `GetActiveInstallationByNode` thiếu enrichment (`f8f388d`) và cập nhật assertion `fleet-grpc-client.tls.spec.ts`; toàn bộ Backend đã merge vào `dev` (`fleet-manager#30`, `core-backend#108` + `#107`).
  - Redesign Fleet Inventory FE (tabs `Active Agents` / `Pending Invitations` / `Revoked`, 5 cột chuẩn, filters, relative time) và xác minh live trên Docker stack đã seed data thật bằng Playwright (Dark/Light).
- **In Progress:**
  - PR `shared-docs` [#28](https://github.com/AR-IMMS/shared-docs/pull/28) (`→ main`) và `ar-imms-frontend` [#12](https://github.com/AR-IMMS/ar-imms-frontend/pull/12) (`→ feat/iam-contract-alignment`) đang ở trạng thái `OPEN`, chờ user xác nhận merge.
- **Blocked / Not Started:**
  - `core-backend` job `build / build-image` fail Trivy scan vì CVE `CVE-2026-146838` (HIGH, unfixed) trên `libc6 2.41-12+deb13u6` — đang chờ user quyết định risk-acceptance trong `.trivyignore.yaml` hay chờ Debian/Distroless patch.
  - Bước 2 Day-2 Lifecycle Controls chưa bắt đầu: Bulk Deployment `Resume`/`Cancel`, Policy `Dry-run`, `GET /fleet/agents/{agentId}/operations`, tinh chỉnh RBAC (`TECHNICIAN`/`OPERATOR`), đồng bộ DTO drift Core ↔ Fleet.

## 4. Locked Decisions & Constraints
- **3-Layer State Model:** Không xóa dữ liệu OpAMP; hạ cấp `RemoteConfigStatus`/hash/components xuống Layer 3 (Diagnostics). Layer 1 trên `FleetAgentView` giữ đúng 3 trục: `trust_status` (`ACTIVE`/`REVOKED`), `connectivity` (`ONLINE`/`OFFLINE` theo 90s window, bỏ `UNKNOWN` ở API/UI), `config_state` (`UNASSIGNED`/`PENDING`/`CONVERGED`/`ERROR`) + `managed_by` (`POLICY`/`MANUAL`/`null`).
- **Schema Freeze (Layer 1):** Giữ `env` + filter `env`, bổ sung `collector_version` và `started_at`; **KHÔNG** thêm `collector_healthy` hay `tags` vào `FleetAgentView`.
- **Keep Existing Duplicate APIs:** Giữ nguyên các cặp API trùng nhẹ (`templates/{id}/instantiate` vs `instantiate-bundle`, `audit-events?agent_id=` vs `agents/{id}/audit-events`, `assignment/rollback` vs `deployments/{id}/targets/{agentId}/rollback`) và `POST /asset-associations/{associationId}/unlink` để tránh breaking FE.
- **Git & Quality Rules:** **KHÔNG BAO GIỜ** `--squash` merge (luôn dùng `--merge` hoặc `--rebase`). Không tự ý sửa `.trivyignore.yaml` nếu user chưa duyệt. Trước khi commit/push `core-backend` bắt buộc chạy `node scripts/quality/check-architecture.mjs`, ESLint, Prettier, `tsc --noEmit`, Jest. Không stage `shared/infra`, `fleet-manager/internal/gen/arimms/`, `.scratch/`, `docs/local/*` khác, hay các script UAT local.
- **Windows Sandbox Pitfalls:** Dùng PowerShell 5.1 (không dùng `&&`/`||`). `pnpm` có thể lỗi `ERR_SQLITE_ERROR` trong sandbox → gọi trực tiếp `.\node_modules\.bin\*.cmd`. `fleet-grpc-client.tls.spec.ts` (OpenSSL), `ticket-evidence.spec.ts`, git hooks (`lefthook`/`husky`), `git push`, `gh` cần `BypassSandbox: true`.

## 5. Session Analytics & Codebase Map
- **Key Findings / Audits:**
  - `docs/shared` là git submodule dùng chung giữa `core-backend` và `fleet-manager`; phải push `shared-docs` trước rồi sync cùng commit SHA (`4a81254`) ở cả 2 repo.
  - `core-backend` `ci.yml` và `ar-imms-frontend` `ci.yml` chỉ auto-trigger `pull_request` vào `main`/`dev` (`core-backend` hỗ trợ `workflow_dispatch`, FE không có).
  - `fleet-manager` `normalizeComponents` bắt buộc đủ 5 key (`receivers`, `processors`, `exporters`, `extensions`, `connectors`) non-nil; `GetActiveInstallationByNode` phải delegate sang `GetInstallationByAgentID` để đảm bảo nhất quán projection.
- **File Map:**
  - `docs/shared/contracts/internal/proto/arimms/fleet/v1/fleet.proto` & `docs/shared/contracts/public-api/fleet-management-v1.openapi.yaml` → Source of truth cho gRPC & Public REST contract Layer 1.
  - `fleet-manager/internal/contexts/identity/infrastructure/mongodb/installation_list.go`, `invitation_list.go`, `queries.go` → MongoDB aggregation enrichment (`connectivity`, `config_state`, `collector_version`, `started_at`), filters và list pending invitations.
  - `fleet-manager/internal/contexts/identity/delivery/grpc/handlers_agent_gate.go` & `handlers_invitation.go` → gRPC handlers trả `FleetAgentView`, summary và invitations.
  - `core-backend/src/modules/agent-management/presentation/fleet-enrollment/fleet-management.controllers.ts`, `fleet-invitation.controller.ts`, `fleet-query.dto.ts` → REST endpoints `/api/v1/fleet/agents`, `/summary`, `/invitations` và Zod query validation.
  - `core-backend/src/modules/agent-management/infrastructure/fleet/fleet-installation.grpc-adapter.ts` & `core-backend/src/modules/agent-management/application/queries/fleet-queries.ts` → Mapping gRPC ↔ `FleetAgentView` và join metadata Asset/Node.
  - `core-backend/.trivyignore.yaml` & `core-backend/Dockerfile` → Pin `libc6=2.41-12+deb13u6` (nguồn gốc `CVE-2026-146838`) và danh sách CVE risk-acceptance hiện tại.
  - `ar-imms-frontend/src/features/web-dashboard/fleet-management/components/inventory/fleet-inventory-view.tsx`, `fleet-inventory-table.tsx`, `fleet-pending-invitations-table.tsx` → UI Fleet Inventory 3 tabs + 5 cột chuẩn Layer 1.
  - `ar-imms-frontend/src/services/fleet-inventory/fleet-inventory-service.ts` & `ar-imms-frontend/src/types/fleet-inventory.ts` → API client & TypeScript contract phía FE.

## 6. Feature Task Tree
- **Deadcode Cleanup & Static Tooling**
  - [x] Setup `deadcode`/`golangci-lint` (`fleet-manager`) và `knip`/`tsc` (`core-backend`)
  - [x] Dọn dead code low-risk, bổ sung unit tests và merge vào `dev`
- **Fleet Inventory Layer 1 (3-Axis Model & Invitations)**
  - [x] Cập nhật contracts (`proto`, `OpenAPI`, `grpc-contract`, FE guide) trong `shared-docs`
  - [x] Triển khai Backend (`fleet-manager` + `core-backend`) và merge vào `dev`
  - [x] Redesign bảng Inventory & tab `Pending Invitations` trên `ar-imms-frontend` + verify Playwright
  - [-] Hoàn tất merge PR còn lại
    - [ ] Merge `AR-IMMS/shared-docs` PR [#28](https://github.com/AR-IMMS/shared-docs/pull/28) → `main` (`--merge`)
    - [ ] Merge `AR-IMMS/ar-imms-frontend` PR [#12](https://github.com/AR-IMMS/ar-imms-frontend/pull/12) → `feat/iam-contract-alignment` (`--merge`)
- **CI Security Gate (`core-backend`)**
  - [ ] Xử lý `CVE-2026-146838` (`libc6 2.41-12+deb13u6`) trong `core-backend` (user duyệt `.trivyignore.yaml` hoặc nâng base image khi Debian có bản vá)
- **Day-2 Lifecycle Controls & UX Backlog (Next Phase)**
  - [ ] Bulk Deployment `Resume` / `Cancel` (`PAUSED`, `SCHEDULED`)
  - [ ] Policy `Dry-run` (blast-radius preview trước khi bật `enabled: true`)
  - [ ] List Operations per Agent (`GET /api/v1/fleet/agents/{agentId}/operations`) + tách/hỗ trợ bulk binary upgrade (`package_releases`)
  - [ ] Tinh chỉnh RBAC (`TECHNICIAN` read, `OPERATOR` ops) và đồng bộ DTO drift Core ↔ Fleet (`max_items`, `timeout`, size limits, audit export limit)
