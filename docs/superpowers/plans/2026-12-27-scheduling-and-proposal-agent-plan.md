# Implementation Plan — Scheduled Maintenance, Recurring PM & Scheduling Proposal Agent

- **Tham chiếu Design Spec:** [2026-12-27-scheduling-and-proposal-agent-design.md](../specs/2026-12-27-scheduling-and-proposal-agent-design.md)
- **Ngày tạo:** 2026-12-27
- **Mục tiêu:** Chia nhỏ lộ trình triển khai thành 4 Wave độc lập theo từng repo (`shared-docs`, `core-backend`, `ar-imms-data-platform`, `ar-imms-frontend`) kèm tiêu chí nghiệm thu và lệnh kiểm tra bắt buộc.

> **Nền tảng đã hoàn thành trên `epic/incident-maintenance-alert` (BE 1.1 → 1.4):**
> - **BE 1.1 (`497fefc`):** `TECHNICIAN` đã có `incident:read`.
> - **BE 1.2 (`a5566e6`):** `LocationScope` và `TelemetryTargetResolution` đã có `rack_id`.
> - **BE 1.3 (`99f69f2`):** `monitoring_alerts` đã lưu alert bị suppress (`suppressionState`, `suppressedByWindowId`) và có `ListAlertsFilter` (`siteId/roomId/rackId/from/to`) + 3 indexes.
> - **BE 1.4 (`89e662f`):** `incidents` đã có persisted ticket drafts, `bulk-dismiss`, và filtered pagination.
>
> **Lưu ý đơn giản hóa Single-DC:** Hệ thống chỉ vận hành **1 DC duy nhất** → dùng `SchedulingPolicy` singleton (`GET/PUT /api/v1/scheduling/policy`) và 1 biến môi trường `SCHEDULING_DC_TIMEZONE` (mặc định `Asia/Ho_Chi_Minh`, UTC+7 cố định, không DST). Mọi timestamp lưu DB và API đều ở UTC.
>
> **Điều kiện tiên quyết FE (từ Review 01):** Trước khi nối UI Scheduling mới vào War Room, đội `ar-imms-frontend` cần đồng bộ các điểm lệch hợp đồng FE ↔ BE ở luồng `Maintenance` (`PATCH` steps, `steps[]`, `RESOLVED_CONFIRMED`) và `Blast Radius` (`impacted[]`).

---

## Wave 1 — Shared Contracts, IAM & Additive Module Hooks (`shared-docs` + `core-backend`)

### WP-1.1: OpenAPI Contracts (`core-backend/docs/shared/contracts/public-api/`)
- **Tạo mới:** `core-backend/docs/shared/contracts/public-api/scheduling-v1.openapi.yaml`
  - Định nghĩa đầy đủ schemas (`SchedulingPolicy`, `ChangeFreeze`, `MaintenanceWindow`, `PmSchedule`, `PmOccurrence`, `ScheduleProposal`, `ConflictDetail`, `ProblemDetailsWithConflicts`) và toàn bộ endpoints tại Mục 7 của Design Spec (singleton `/api/v1/scheduling/policy`, không cần `site_id` hay trường chọn `timezone`).
  - Bắt buộc `Idempotency-Key` cho mọi `POST`/`PUT`/`PATCH`, `schema_version: "1.0"`, UTC timestamps (`ISO-8601 Z`).
- **Cập nhật Additive:**
  - `maintenance-v1.openapi.yaml`: Thêm các trường nullable `schedule_id`, `occurrence_id`, `maintenance_window_id`, `scheduled_start_at`, `scheduled_end_at`, `due_at` vào `MaintenanceActivity`.
- **Verify:** `npx @redocly/cli lint docs/shared/contracts/public-api/scheduling-v1.openapi.yaml`

### WP-1.2: IAM Permissions (`core-backend/src/modules/iam/`)
- **File sửa:**
  - `src/modules/iam/domain/permission-catalog.ts`: Thêm `'scheduling:read'`, `'scheduling:manage'`, `'scheduling:override'` vào `IAM_PERMISSION_CODES`.
  - `src/modules/iam/domain/role-permissions.ts`:
    - `TECHNICIAN`: thêm `'scheduling:read'`.
    - `OPERATOR`: thêm `'scheduling:read'`, `'scheduling:manage'`.
    - `IT_ADMIN`: tự động kế thừa toàn bộ `IAM_PERMISSION_CODES` (gồm `scheduling:override`).
- **Tests:** Cập nhật unit test IAM role permissions xác minh `TECHNICIAN` không có `scheduling:manage`/`override` và `OPERATOR` không có `scheduling:override`.

### WP-1.3: Monitoring Inbound/Outbound Ports (`core-backend/src/modules/monitoring/`)
- **Tạo mới (Public Contracts — không import `scheduling`):**
  - `src/modules/monitoring/contracts/alert-suppression-window.contract.ts`:
    - Token `ALERT_SUPPRESSION_WINDOW_EVALUATOR_PORT`
    - Interface `AlertSuppressionWindowEvaluatorPort.evaluateSuppression(input: { assetRef, locationScope, at }): Promise<{ suppressed: boolean; windowId: string | null }>`
  - `src/modules/monitoring/contracts/window-reconciliation.contract.ts`:
    - Token `MONITORING_WINDOW_RECONCILIATION_PORT`
    - Interface `MonitoringWindowReconciliationPort.reconcileClosedWindow(windowId: string): Promise<{ reconciledCount: number; incidentIds: string[] }>`
  - `src/modules/monitoring/contracts/monitoring-alert-queries.contract.ts`:
    - Token `MONITORING_ALERT_QUERIES_PORT` phục vụ Proactive Scan đọc recurring/flapping alerts theo `site_id`/`room_id`/`rack_id` và khoảng thời gian.
- **File sửa:**
  - `src/modules/monitoring/application/ingest-alerts.use-case.ts`: Inject `@Optional() @Inject(ALERT_SUPPRESSION_WINDOW_EVALUATOR_PORT)` và thay thế phần hardcode `suppressedByWindowId: null` bằng logic gọi evaluator khi `target_lifecycle_state !== 'MAINTENANCE'` (tái sử dụng `LocationScope.rack_id` từ BE 1.2 và logic lưu alert bị suppress đã hoàn thành ở BE 1.3).
  - `src/modules/monitoring/infrastructure/mongodb/`: Implement `MonitoringWindowReconciliationAdapter` + `MonitoringAlertQueriesAdapter` (delegate sang `listAlerts()` của BE 1.3) + thêm index `{ suppressedByWindowId: 1, status: 1 }`.
- **Tests:** Unit test cho `IngestAlertsUseCase` (covered by active window → saved & not correlated) và `reconcileClosedWindow()` (still firing & uncovered → correlated to Incident; covered by another active window or `ASSET_MAINTENANCE` → stays suppressed).

### WP-1.4: Maintenance Additive Fields (`core-backend/src/modules/maintenance/`)
- **File sửa:**
  - `src/modules/maintenance/domain/maintenance-activity.ts` & `contracts/v1/maintenance-activity.v1.ts`: Thêm 6 trường nullable (`scheduleId`, `occurrenceId`, `maintenanceWindowId`, `scheduledStartAt`, `scheduledEndAt`, `dueAt`).
  - `src/modules/maintenance/application/maintenance-activity.use-cases.ts` & `maintenance-serializer.ts`: Nhận và serialize các trường mới.
  - `src/modules/maintenance/infrastructure/mongodb/`: Cập nhật schema + migration + thêm index `{ scheduleId: 1, occurrenceId: 1 }`.
- **Verify Wave 1:** `pnpm run typecheck && pnpm run lint && pnpm test` trong `core-backend`.

---

## Wave 2 — `SchedulingModule` Core Deterministic Engine (`core-backend`)

### WP-2.1: Domain & Contracts (`src/modules/scheduling/domain/` & `contracts/`)
- **Contracts (`contracts/`):** Không import NestJS/Mongoose. Export `SCHEDULING_WINDOW_QUERIES_PORT` và v1 event/DTO types.
- **Domain (`domain/`):** Không import `@nestjs/*`, `mongoose`, `@restatedev/*`.
  - `scheduling-policy.ts`, `change-freeze.ts`, `maintenance-window.ts`, `pm-schedule.ts`, `pm-occurrence.ts`, `schedule-proposal.ts`.
  - `rrule-calculator.ts`: Tính `next_run_at_utc` từ RFC 5545 `rrule` theo `SCHEDULING_DC_TIMEZONE` (mặc định `Asia/Ho_Chi_Minh`, UTC+7 cố định, không xử lý DST).
  - `conflict-evaluator.ts`: Thuật toán thuần kiểm tra `CHANGE_FREEZE_OVERLAP` (`HARD_BLOCK`), `REDUNDANCY_N_PLUS_1_LOSS` (`HARD_BLOCK` dựa trên đồ thị `powered_by`/`cooled_by`), và 4 `SOFT_WARNING`.
- **Tests:** Unit tests thuần cho state machine transitions, RRULE theo `Asia/Ho_Chi_Minh` → UTC, và `conflict-evaluator` (bao gồm case PDU-A + PDU-B cấp nguồn Node-01).

### WP-2.2: MongoDB Persistence & Migrations (`src/modules/scheduling/infrastructure/mongodb/`)
- Tạo Mongoose schemas, stores, và idempotent index migrations cho 6 collections:
  - `scheduling_policies` (singleton `pol-default`)
  - `scheduling_change_freezes`
  - `scheduling_maintenance_windows`
  - `scheduling_pm_schedules`
  - `scheduling_pm_occurrences` (unique compound index `{ scheduleId: 1, occurrenceKey: 1 }`)
  - `scheduling_proposals`
- Bổ sung idempotency key store cho mutation endpoints.

### WP-2.3: Application Use Cases & Composition Bridge
- **Use Cases (`src/modules/scheduling/application/`):**
  - `SchedulingPolicyUseCases`, `ChangeFreezeUseCases`, `MaintenanceWindowUseCases`, `PmScheduleUseCases`, `ScheduleProposalUseCases` (Request On-Demand, Run Scan Now, Callback Receiver, 1-click Approve, Reject).
  - Mọi mutation dùng `UnitOfWorkPort`, `OutboxWriterPort` (`AuditFactV2`), và kiểm tra `Idempotency-Key`.
  - Explicit Override check: yêu cầu `scheduling:override` + `override_reason.length >= 10` + `override_confirmed === true` khi có `HARD_BLOCK`.
- **Composition Root Bridge (`src/app/scheduling-monitoring.bridge.ts`):**
  - Cung cấp `ALERT_SUPPRESSION_WINDOW_EVALUATOR_PORT` cho `MonitoringModule` bằng cách delegate sang `SCHEDULING_WINDOW_QUERIES_PORT` của `SchedulingModule`.
  - Đăng ký `SchedulingModule` trong `src/app/app.module.ts`.

### WP-2.4: Restate Durable Workflows & HTTP Controllers
- **Restate Workflows (`src/modules/scheduling/infrastructure/restate/`):**
  - `MaintenanceWindowWorkflow`: `SCHEDULED → ACTIVE` tại `starts_at_utc`; hỗ trợ signal `extend` / `endEarly` / `cancel`; khi đóng chuyển `COMPLETED` và gọi `MONITORING_WINDOW_RECONCILIATION_PORT.reconcileClosedWindow(windowId)`.
  - `PmScheduleWorkflow`: Ngủ tới `next_run_at - lead_time`; kiểm tra `overlap_policy`; check `conflict-evaluator` (nếu dính `HARD_BLOCK` → `BLOCKED_CONFLICT` + dispatch Scheduling Agent); nếu sạch → idempotently tạo Zammad Ticket + `MaintenanceActivity (PLANNED)` + optional `MaintenanceWindow`.
  - `ProactiveSchedulingScanWorkflow`: Chạy định kỳ theo cron hoặc khi bấm `Run Scan Now`.
- **REST Presentation (`src/modules/scheduling/presentation/`):**
  - `SchedulingPolicyController`, `ChangeFreezeController`, `MaintenanceWindowController`, `PmScheduleController`, `ScheduleProposalController` với `z.strictObject` (Zod), `@RequirePermissions(...)`, và `@ApiTags`/`@ApiOperation`.
- **Verify Wave 2:**
  - `pnpm run typecheck`
  - `pnpm run lint` *(bắt buộc `0` vi phạm mới trong `node scripts/quality/check-architecture.mjs`)*
  - `pnpm test` (unit + integration tests cho reconciliation, N+1 block, override, PM materialization).

---

## Wave 3 — Scheduling Proposal Agent (`ar-imms-data-platform`)

### WP-3.1: Contracts (`src/contracts/v1/scheduling.py`)
- Định nghĩa Pydantic v2 models (`SchedulingProposalRequestV1`, `SchedulingScanRequestV1`, `CandidateSlotV1`, `SchedulingProposalCallbackV1`, `ChecklistDraftItemV1`) với `schema_version = "1.0"`.
- Export trong `src/contracts/v1/__init__.py`. Không import `storage`, `arimms_dp`, `ai_runtime`, hay `eval`.

### WP-3.2: Deterministic Solver, Consolidator & Synthesizer (`src/ai_runtime/scheduling/`)
- `solver.py`:
  - Quét `[search_from_utc, search_to_utc]` bước 15 phút.
  - Loại bỏ 100% slot trùng `change_freezes[]` hoặc gây `REDUNDANCY_N_PLUS_1_LOSS`.
  - Tính điểm theo 4 yếu tố + `earliness_bonus` khi `urgency == "URGENT"`.
  - Trả Top-3 candidate slots hoặc `abstain` nếu 0 slot hợp lệ.
- `consolidator.py`:
  - Gom nhóm recurring/flapping alerts + upcoming PMs theo `rack_id` / `room_id` để tạo batch proposal.
- `synthesizer.py`:
  - Dùng `KnowledgeRetriever` + `GeminiLLMProvider` viết `rationale`, `checklist_draft[]`, `citations[]`.
  - Có deterministic template fallback (`fallback_used = True`) khi `llm=None` hoặc LLM timeout/error.
- `agent.py`: Điều phối toàn bộ flow và POST callback về `core-backend` (`/api/v1/scheduling/proposals/callback`) với bearer token.

### WP-3.3: FastAPI Endpoints & Offline Eval (`src/ai_runtime/app.py` & `tests/`)
- Thêm `POST /v1/scheduling/propose` và `POST /v1/scheduling/scan` dùng `_verify_dispatch_token`.
- Viết unit + scenario tests trong `tests/test_scheduling_solver.py` và `tests/test_scheduling_agent.py` (kiểm chứng `0%` hard-block violations, `>= 90%` top-1 accuracy trên tập synthetic DC scenarios, `100%` abstain & fallback).
- **Verify Wave 3:** `uv run pytest && uv run lint-imports` trong `ar-imms-data-platform`.

---

## Wave 4 — Backend Readiness Review, Contract/DB/Architecture Audit & Local Docker E2E (`PROFILE=ticket`)

- **Mục tiêu:** Thực hiện đánh giá read-only trước khi bàn giao cho Frontend theo chuẩn skill `review-backend-readiness` across 9 gates (`G1`–`G9`):
  - **Track A (`G1` Business, `G2` Architecture/Dead Code, `G3` APIs/Contracts, static `G6`):** Truy vết invariants, kiểm tra API dư thừa/thiếu, kiểm tra nested/circular module imports & dead code, đối chiếu OpenAPI ↔ Zod/NestJS ↔ Python Pydantic ↔ Infra env/tokens.
  - **Track B (`G4` DB/Indexes/Explain, `G5` Cross-Service Integration, runtime `G6`, `G7` Local Docker Stack E2E `PROFILE=ticket` gồm Zammad, `G8` Scale/NFR):** Kiểm chứng schema/index trên MongoDB thật, kiểm chứng tích hợp `core-backend` ↔ `sre-agent` ↔ `Restate` ↔ `MongoDB` ↔ `Zammad` trên Local Docker Stack, đo hiệu năng solver/queries.
  - **Output (`G9`):** Báo cáo `READY | CONDITIONAL | BLOCKED` kèm danh sách Findings theo mức độ nghiêm trọng để duyệt fix trước khi sang Wave 5.

---

## Wave 5 — Web Frontend & E2E Demo (`ar-imms-frontend`)

### WP-5.1: API Client & Types (`src/services/`, `src/types/`)
- Sinh/khai báo TypeScript types và Zod schemas khớp 100% `scheduling-v1.openapi.yaml` (không dùng field sai tên như `checklist`/`impacted_nodes`).
- Kết nối đầy đủ endpoints `/api/v1/scheduling/*` kèm `Idempotency-Key` generator.

### WP-5.2: UI Views & Demo Readiness
- **Trang `/scheduling` (4 Tabs):** Windows Timeline, PM Schedules (hiển thị cố định badge múi giờ `UTC+7 / Asia/Ho_Chi_Minh`, không có dropdown timezone), Change Freezes, AI Proposal Inbox (kèm nút **`Run Scan Now`**, hiển thị Top-3 Candidate Slots + score breakdown + `abstain`/`fallback` badge + **1-click `Approve`**).
- **War Room Action:** Nút **"Propose Maintenance Schedule"** (`ROUTINE` / `URGENT`) ngay trong `IncidentWarRoomView`.
- **Guardrail Conflict Modal:** Hiển thị `409 Conflict` `conflicts[]` trực quan; chỉ hiện form `OVERRIDE` (`override_reason` + confirm) khi user có quyền `scheduling:override`.
- **Verify Wave 5:** `pnpm run typecheck && pnpm run lint && pnpm run build` trong `ar-imms-frontend`, sau đó chạy thử trọn vẹn **Kịch bản Live Demo 5 phút** ở Mục 8.2 của Design Spec.
