# Design Spec — Scheduled Maintenance, Recurring PM & Scheduling Proposal Agent

- **Phiên bản:** v1.0
- **Ngày tạo:** 2026-12-27
- **Trạng thái:** Approved for Implementation Planning (Output từ `/grill-me` DC Ops Design Review)
- **Phạm vi Repository:** `core-backend`, `shared-docs` (OpenAPI), `ar-imms-data-platform`, `ar-imms-frontend`
- **Tham chiếu gốc:** [review-01-dc-ops-engineer-2026-12-22.md](../../shared/reviews/review-01-dc-ops-engineer-2026-12-22.md)

---

## 1. Bối cảnh & Mục tiêu (Context & Goals)

### 1.1. Khoảng trống từ Review 01 (Góc nhìn DC Ops Engineer)
Trong `review-01-dc-ops-engineer-2026-12-22.md`, mảng Day-2 Operations chỉ đạt **3.5/10** vì hệ thống thiếu công cụ lập lịch bảo trì và bảo vệ vận hành theo giờ:
- **Cửa sổ bảo trì theo lịch (`MaintenanceWindow`):** Hiện chỉ mute được alert khi kỹ thuật viên khóa tay `Asset.lifecycle_state === 'MAINTENANCE'`. Không đặt lịch mute trước theo `Site / Room / Rack / Asset` được và dễ quên mở khóa sau bảo trì.
- **Bảo trì định kỳ (`PmSchedule`):** `MaintenanceModule` hiện chỉ tạo `MaintenanceActivity` thủ công gắn cứng với 1 `ticket_id` có sẵn, chưa có lịch lặp `RRULE`/cron cho UPS, CRAC, firmware, hay theo dõi quá hạn (`OVERDUE`).
- **Tích hợp AI an toàn:** AI SRE hiện tại giữ nguyên tắc read-only + `abstain` (và chưa vượt eval gate `rca_top1=45.73%`), nên mọi tính năng "Agent tự động lên lịch" **tuyệt đối không được tự ý khóa máy hay tự mute alert** lúc 2 giờ sáng.

### 1.2. Mức độ sẵn sàng của Codebase hiện tại (cập nhật tới BE 1.1 → 1.4 trên `epic/incident-maintenance-alert`)
Kiểm tra codebase thực tế cho thấy nền tảng đã mở sẵn đầy đủ các điểm nối:
- **BE 1.1 (`497fefc`):** Đã cấp quyền `incident:read` mặc định cho `TECHNICIAN`, giúp kỹ thuật viên hiện trường/AR xem được ngữ cảnh Incident khi bổ sung `scheduling:read`.
- **BE 1.2 (`a5566e6`):** Đã bổ sung `rack_id` vào `LocationScope` và `TelemetryTargetResolution` (`asset-graph.contract.ts`) — alert ingest có sẵn `{ site_id, room_id, rack_id }` để khớp scope `SITE | ROOM | RACK | ASSET` mà không tốn query phụ.
- **BE 1.3 (`99f69f2`):** `monitoring/domain/normalized-alert.ts` và `ingest-alerts.use-case.ts` đã lưu đầy đủ alert bị suppress (`AlertSuppressionState = 'NONE' | 'ASSET_MAINTENANCE' | 'SCHEDULED_WINDOW'`, `suppressedByWindowId: string | null`), bổ sung `ListAlertsFilter` (`siteId`, `roomId`, `rackId`, `from`, `to`, `suppressionState`) cùng 3 index `monitoring_alerts` — sẵn sàng cho cả suppression evaluator và Proactive Scan.
- **BE 1.4 (`89e662f`):** `incidents` đã có persisted ticket drafts, `bulk-dismiss`, và filtered keyset pagination.
- `core-backend/src/platform/orchestration/`: Đã có sẵn `@restatedev/restate-sdk` cho durable sleep/timer và retry workflow.
- `core-backend/src/modules/asset-topology/contracts/asset-graph.contract.ts`: `AssetGraphQueriesPort` đã cung cấp đủ `contains`, `runs_on`, `depends_on`, `powered_by`, `cooled_by`, `computeBlastRadius()`, và `resolveLocationScope()`.
- `ar-imms-data-platform/src/ai_runtime/`: Đã có FastAPI read-only (`:8090`), `GeminiLLMProvider`, `KnowledgeRetriever`, dispatch auth HMAC/Bearer và cơ chế signed callback về `core-backend`.

### 1.3. Phạm vi (In-Scope vs Explicitly Deferred)
- **In-Scope:**
  1. **Scheduled Maintenance Windows** (`win-*`): Cửa sổ bảo trì theo khung giờ & scope (`SITE | ROOM | RACK | ASSET`) để auto-suppress alert mà vẫn lưu DB để hậu kiểm, kèm đối soát sau khi đóng cửa sổ.
  2. **Recurring Preventive Maintenance (`PmSchedule` `pms-*` & `PmOccurrence` `pmo-*`)**: Lịch lặp `RRULE`/cron theo múi giờ DC cố định `SCHEDULING_DC_TIMEZONE` (mặc định `Asia/Ho_Chi_Minh`, UTC+7 cố định, không DST), lead-time tự sinh Zammad Ticket + `MaintenanceActivity (PLANNED)` + optional `MaintenanceWindow`, theo dõi `OVERDUE`.
  3. **Change Freezes (`frz-*`) & Single-DC Scheduling Policy (`SchedulingPolicy`)**: Cửa sổ cấm thay đổi và cấu hình khung giờ thấp điểm (`preferred_hours`) chung cho 1 Data Center duy nhất (`timezone` đọc từ env `SCHEDULING_DC_TIMEZONE`).
  4. **Deterministic Guardrails & Conflict Engine**: Kiểm tra Change Freeze và mất dự phòng N+1 (`powered_by` / `cooled_by`) trên Asset Graph; 2 luồng duyệt gọn nhẹ (`Normal 1-click` + `Explicit Override` với `scheduling:override` + `AuditFactV2`).
  5. **Scheduling Proposal Agent (`prp-*`)**: **100% Proposal-Only** (Human-in-the-Loop bắt buộc), hỗ trợ **On-Demand** (`ROUTINE` / `URGENT`) và **Proactive Scan** (định kỳ + nút `Run Scan Now`), trả về Top-3 khung giờ tối ưu kèm giải thích, checklist draft và cơ chế `abstain`.
- **Explicitly Deferred (Phase sau):**
  - **Shift / On-Call Roster & Handover** (sẽ đi cùng Outbound Paging — Slack/PagerDuty/SMS). Thiết kế hiện tại giữ sẵn các trường additive (`assigned_to`, `default_business_owner_user_id`, `default_assignee_user_id`, `assignee_role`) để cắm On-Call Resolver về sau mà không phá contract.

---

## 2. Kiến trúc hệ thống & Ranh giới Module

### 2.1. Sơ đồ luồng & phụ thuộc Acyclic (DAG)

```mermaid
flowchart TD
  FE["ar-imms-frontend (Scheduling Hub & War Room)"] -->|REST + Idempotency-Key| CTRL["core-backend: SchedulingModule (presentation)"]
  CTRL --> APP["Scheduling Use Cases (application)"]
  APP --> DOM["Scheduling Domain & Guardrails (domain)"]
  APP --> RESTATE["Restate Durable Workflows (Window / PM / Scan)"]
  APP --> ASSET["AssetTopology (ASSET_GRAPH_QUERIES_PORT)"]
  APP --> MAINT["MaintenanceModule (Create PLANNED Activity)"]
  APP --> TICKET["TicketModule (TicketWorkflow serviceUserId)"]
  APP --> AUDIT["Platform Outbox + AuditFactV2"]

  APP -->|"POST /v1/scheduling/propose & /scan (Bearer)"| AI["ar-imms-data-platform: ai_runtime (:8090, Read-Only)"]
  AI -->|"POST /api/v1/scheduling/proposals/callback (Signed)"| CTRL

  MON_IN["Alertmanager / Grafana Webhook"] --> INGEST["Monitoring: IngestAlertsUseCase"]
  INGEST -.->|"Optional Port: ALERT_SUPPRESSION_WINDOW_EVALUATOR_PORT"| BRIDGE["src/app/scheduling-monitoring.bridge.ts"]
  BRIDGE --> APP
  APP -->|"MONITORING_WINDOW_RECONCILIATION_PORT & ALERT_QUERIES_PORT"| MON_PORT["Monitoring Contracts"]
```

### 2.2. Tuân thủ Boundary Rules
- **`core-backend` (`scripts/quality/check-architecture.mjs`):**
  - **Không tạo vòng phụ thuộc (`module-cycle`):** `monitoring` tuyệt đối không import `scheduling`. `monitoring` chỉ định nghĩa inbound port `ALERT_SUPPRESSION_WINDOW_EVALUATOR_PORT` trong `src/modules/monitoring/contracts/alert-suppression-window.contract.ts` (inject `@Optional()` trong `IngestAlertsUseCase`). `src/app/` composition root nối port này sang `scheduling`.
  - **`domain/` thuần khiết (`domain-framework`, `domain-inward`):** Không import `@nestjs/*`, `mongoose`, `@restatedev/*` hay `application/infrastructure/presentation`.
  - **`contracts/` thuần khiết (`contract-framework`, `contract-private`):** Chỉ chứa TypeScript interfaces/types/tokens, không import NestJS, Mongoose hay internals của module.
- **`ar-imms-data-platform` (`pyproject.toml` `import-linter`):**
  - Hợp đồng Pydantic đặt tại `src/contracts/v1/scheduling.py` (không import package nội bộ nào).
  - Logic AI đặt tại `src/ai_runtime/scheduling/` (`solver.py`, `consolidator.py`, `synthesizer.py`, `agent.py`), không import `storage`, `duckdb`, hoặc `eval` (tuân thủ 100% 7 luật `import-linter`).

---

## 3. Domain Model & State Machines

Tất cả timestamp lưu trữ và truyền tải đều ở **UTC (`Date` / ISO-8601 `Z`)**, tách biệt `event_time_utc` và `ingested_time_utc` ở event envelope. Do hệ thống chỉ vận hành **1 Data Center duy nhất**, múi giờ địa phương được cố định qua biến môi trường `SCHEDULING_DC_TIMEZONE` (mặc định `Asia/Ho_Chi_Minh`, UTC+7 cố định, không có DST) — không lưu hay cấu hình timezone riêng trên từng Site/PM. Mọi ID nghiệp vụ đều là opaque string có prefix cố định. Tách biệt 3 lớp: **Persistence Doc (Bronze/Mongo)** ↔ **Domain Record (Silver)** ↔ **API/Event Contract v1 (Gold)**.

### 3.1. Các Aggregate & Collection chính

| Aggregate / Entity | Prefix ID | Mongo Collection | Trường cốt lõi & Bất biến |
| --- | --- | --- | --- |
| `SchedulingPolicy` | `pol-` | `scheduling_policies` | Singleton (`pol-default`) cho toàn DC; `timezone` (read-only từ `SCHEDULING_DC_TIMEZONE`, mặc định `Asia/Ho_Chi_Minh`), `preferred_hours[]` (`{ day_of_week, start_hhmm, end_hhmm }`), `max_concurrent_windows_per_rack` (default `2`), `default_lead_time_minutes` (default `1440`), `proactive_scan_enabled`, `proactive_scan_cron`. |
| `ChangeFreeze` | `frz-` | `scheduling_change_freezes` | `freeze_id`, `title`, `reason`, `scope_type` (`SITE\|ROOM\|RACK\|ASSET`), `scope_ids[]`, `starts_at_utc`, `ends_at_utc`, `status` (`ACTIVE\|CANCELLED`), `created_by`, `cancelled_by`, `cancel_reason`. |
| `MaintenanceWindow` | `win-` | `scheduling_maintenance_windows` | `window_id`, `title`, `reason`, `scope_type` (`SITE\|ROOM\|RACK\|ASSET`), `scope_ids[]`, `resolved_asset_refs[]`, `starts_at_utc`, `ends_at_utc`, `status` (`SCHEDULED\|ACTIVE\|COMPLETED\|CANCELLED`), `source` (`MANUAL\|PM_SCHEDULE\|PROPOSAL`), `source_ref_id`, `ticket_id`, `incident_id`, `override_applied`, `override_reason`, `suppressed_alert_count`, `reconciled_alert_count`, `reconciled_at_utc`. |
| `PmSchedule` | `pms-` | `scheduling_pm_schedules` | `schedule_id`, `title`, `description`, `scope_type`, `scope_ids[]`, `rrule` (RFC 5545, tính theo `SCHEDULING_DC_TIMEZONE`), `lead_time_minutes`, `duration_minutes`, `overlap_policy` (`SKIP_IF_PREVIOUS_OPEN\|ALLOW`), `auto_create_window`, `requires_asset_lock`, `checklist_template[]`, `default_business_owner_user_id`, `default_assignee_user_id`, `assignee_role`, `priority_id`, `status` (`ACTIVE\|PAUSED\|ARCHIVED`), `next_run_at_utc`. |
| `PmOccurrence` | `pmo-` | `scheduling_pm_occurrences` | `occurrence_id`, `schedule_id`, `occurrence_key` (unique per schedule, VD `2027-01-01T02:00:00Z`), `scheduled_start_at_utc`, `scheduled_end_at_utc`, `due_at_utc`, `status` (`SCHEDULED\|MATERIALIZED\|BLOCKED_CONFLICT\|SKIPPED_OVERLAP\|OVERDUE\|COMPLETED`), `ticket_id`, `activity_id`, `window_id`, `proposal_id`, `conflict_summary[]`. |
| `ScheduleProposal` | `prp-` | `scheduling_proposals` | `proposal_id`, `trigger_source` (`ON_DEMAND\|PROACTIVE_SCAN\|PM_CONFLICT`), `urgency` (`ROUTINE\|URGENT`), `status` (`GENERATING\|PROPOSED\|ABSTAINED\|APPROVED\|REJECTED\|EXPIRED\|FAILED`), `target_asset_refs[]`, `incident_id`, `ticket_id`, `pm_occurrence_id`, `candidate_slots[]` (Top-3), `selected_slot_index`, `rationale`, `checklist_draft[]`, `citations[]`, `abstain_reason`, `fallback_used`, `approved_window_id`, `approved_by`, `rejected_reason`, `expires_at_utc`. |

### 3.2. Thay đổi Additive trên các Module hiện có
- **`MaintenanceActivity` (`core-backend/src/modules/maintenance/`):** Chỉ thêm các trường nullable (không đổi tên/kiểu dữ liệu cũ):
  - `schedule_id: string | null`
  - `occurrence_id: string | null`
  - `maintenance_window_id: string | null`
  - `scheduled_start_at: Date | null`
  - `scheduled_end_at: Date | null`
  - `due_at: Date | null`
- **`NormalizedAlertRecord` (`monitoring`):** Đã có sẵn `suppressionState: 'NONE' | 'ASSET_MAINTENANCE' | 'SCHEDULED_WINDOW'` và `suppressedByWindowId: string | null` — giữ nguyên contract, bổ sung index MongoDB `{ suppressedByWindowId: 1, status: 1 }` để query đối soát nhanh.

### 3.3. State Machines

#### A. `MaintenanceWindow` Lifecycle
```mermaid
stateDiagram-v2
  [*] --> SCHEDULED: Create / Approve Proposal / PM Materialize
  SCHEDULED --> ACTIVE: Restate timer at starts_at_utc
  SCHEDULED --> CANCELLED: Cancel before start
  ACTIVE --> ACTIVE: Extend ends_at_utc (audited)
  ACTIVE --> COMPLETED: Restate timer at ends_at_utc OR End Early
  ACTIVE --> CANCELLED: Emergency Abort Window
  COMPLETED --> [*]: Trigger reconcileClosedWindow()
  CANCELLED --> [*]: Trigger reconcileClosedWindow() if was ACTIVE
```

#### B. `ScheduleProposal` Lifecycle
```mermaid
stateDiagram-v2
  [*] --> GENERATING: On-Demand / Proactive Scan / PM Conflict
  GENERATING --> PROPOSED: Callback with >= 1 valid slot
  GENERATING --> ABSTAINED: No safe slot or insufficient context
  GENERATING --> FAILED: Dispatch timeout / runtime error
  PROPOSED --> APPROVED: Operator 1-click Approve (creates Window/Activity)
  PROPOSED --> REJECTED: Operator Reject with reason
  PROPOSED --> EXPIRED: Restate TTL timer past expires_at_utc
```

---

## 4. Deterministic Guardrails & Conflict Engine

Mọi thao tác **Preview**, **Create Window**, **Approve Proposal**, hoặc **Materialize PM** đều phải đi qua `SchedulingConflictEvaluator` (code TypeScript thuần trong `scheduling/domain/`, kết hợp dữ liệu snapshot từ `AssetGraphQueriesPort`):

### 4.1. Quy tắc kiểm tra
1. **Scope Expansion (`SITE ⊇ ROOM ⊇ RACK ⊇ ASSET`):**
   - Dùng `AssetGraphQueriesPort.getSnapshot()` và `resolveLocationScope()` để quy đổi `scope_type + scope_ids` thành tập `resolved_asset_refs[]`.
2. **`HARD_BLOCK` #1 — `CHANGE_FREEZE_OVERLAP`:**
   - Giao nhau về thời gian (`window.starts_at < freeze.ends_at && window.ends_at > freeze.starts_at`) với bất kỳ `ChangeFreeze (ACTIVE)` nào có scope giao với `resolved_asset_refs[]`.
3. **`HARD_BLOCK` #2 — `REDUNDANCY_N_PLUS_1_LOSS` (Kiểm tra dự phòng A/B trên Graph):**
   - Với mỗi asset `A` thuộc `resolved_asset_refs[]`: tìm toàn bộ node `D` có cạnh `D --powered_by--> A` hoặc `D --cooled_by--> A`.
   - Tìm tất cả nguồn cấp `P_all` của `D` theo cùng loại cạnh (`powered_by` hoặc `cooled_by`).
   - Nếu `|P_all| >= 2` (có cấu hình dự phòng N+1) và **mọi nguồn còn lại** trong `P_all \ {A}` đều đang bị phủ bởi `MaintenanceWindow (SCHEDULED|ACTIVE)` giao thời gian HOẶC đang ở `Asset.lifecycle_state === 'MAINTENANCE'`, trả về `HARD_BLOCK` kèm `downstream_asset_ref = D` và danh sách `conflicting_window_ids`.
4. **`SOFT_WARNING` (Không chặn, trả về cảnh báo rõ ràng):**
   - `DIRECT_SCOPE_OVERLAP`: Trùng lịch với Window khác trên cùng asset (không mất N+1).
   - `BLAST_RADIUS_OVERLAP`: Có workload/dependency chung (`depends_on` / `runs_on`) đang bảo trì đồng thời.
   - `RACK_CONCURRENCY_EXCEEDED`: Số window đồng thời trong cùng 1 Rack vượt `SchedulingPolicy.max_concurrent_windows_per_rack`.
   - `OUTSIDE_PREFERRED_HOURS`: Khung giờ nằm ngoài `preferred_hours` của DC.

### 4.2. Cơ chế Governance 2 luồng (Normal + Explicit Override)
- **Normal Path:** Không có `HARD_BLOCK` → `OPERATOR` hoặc `IT_ADMIN` (`scheduling:manage`) tạo/duyệt thành công trong 1 bước.
- **Hard-Block & Explicit Override Path:**
  - Nếu có `>= 1 HARD_BLOCK` và request không bật override → trả về **`409 Conflict`** (RFC Problem Details kèm mảng `conflicts[]`).
  - Nếu client gửi kèm `override_confirmed: true` + `override_reason` (bắt buộc không rỗng, tối thiểu 10 ký tự): kiểm tra quyền **`scheduling:override`** (`IT_ADMIN` mặc định; có thể cấp qua IAM `additionalPermissions`). Nếu hợp lệ, cho phép tạo/duyệt, lưu `override_applied: true`, `override_reason`, và ghi sự kiện `AuditFactV2` (`SCHEDULING_HARD_BLOCK_OVERRIDDEN`).

---

## 5. Thực thi bền vững (Restate), Suppression & Post-Window Reconciliation

```mermaid
sequenceDiagram
  participant AM as Alertmanager/Grafana
  participant ING as IngestAlertsUseCase
  participant WIN as Scheduling (WindowEvaluator)
  participant RST as Restate MaintenanceWindowWorkflow
  participant REC as Monitoring (ReconcilePort)
  participant INC as IncidentCorrelator

  AM->>ING: Webhook Alert (firing)
  ING->>WIN: evaluateSuppression(asset_ref, location, now)
  alt Covered by ACTIVE MaintenanceWindow
    WIN-->>ING: { suppressed: true, windowId: "win-123" }
    ING->>ING: Save alert (suppressionState=SCHEDULED_WINDOW, suppressedByWindowId=win-123)
    Note over ING: Skip Incident correlation
  end

  Note over RST: At ends_at_utc (or End Early)
  RST->>WIN: Close window -> COMPLETED
  RST->>REC: reconcileClosedWindow("win-123")
  REC->>REC: Query firing alerts where suppressedByWindowId="win-123"
  REC->>WIN: Re-check if covered by another ACTIVE window or ASSET_MAINTENANCE
  alt Still uncovered & firing
    REC->>INC: Correlate alert -> Create/Update Incident immediately
  end
```

### 5.1. Bảo đảm tính đúng đắn cho PM Schedule Materialization
- Restate `PmScheduleWorkflow` dùng `SCHEDULING_DC_TIMEZONE` (mặc định `Asia/Ho_Chi_Minh`, UTC+7 cố định, không có trường hợp biên DST) để tính `occurrence_key` và quy đổi sang `scheduled_start_at_utc` / `scheduled_end_at_utc`.
- Ngủ bền vững tới `scheduled_start_at_utc - lead_time_minutes`.
- Khi thức dậy:
  1. Kiểm tra `overlap_policy`: nếu là `SKIP_IF_PREVIOUS_OPEN` và kỳ trước vẫn chưa `COMPLETED` → nếu đã quá `due_at_utc` thì cập nhật kỳ trước sang `OVERDUE`, đánh dấu kỳ hiện tại `SKIPPED_OVERLAP`, ghi audit và tính kỳ kế tiếp.
  2. Chạy `SchedulingConflictEvaluator`: nếu dính `HARD_BLOCK` (VD có Change Freeze mới thêm sau khi tạo lịch PM) → **không tạo Window xung đột**, đánh dấu `PmOccurrence = BLOCKED_CONFLICT`, và tự động gọi Scheduling Agent với `trigger_source = 'PM_CONFLICT'` để sinh đề xuất dời lịch.
  3. Nếu hợp lệ → dùng key idempotency `pm:${scheduleId}:${occurrenceKey}` tuần tự tạo: (a) Zammad Ticket qua `TicketWorkflow` (`serviceUserId`), (b) `MaintenanceActivity (PLANNED)`, (c) `MaintenanceWindow (SCHEDULED)` nếu `auto_create_window = true`.

---

## 6. Scheduling Proposal Agent (`ar-imms-data-platform`)

### 6.1. Nguyên tắc thiết kế & Ranh giới
- **100% Read-Only & Proposal-Only:** `core-backend` đóng băng toàn bộ ngữ cảnh vào request (`SchedulingProposalRequestV1` / `SchedulingScanRequestV1`) gửi qua `POST /v1/scheduling/propose` và `POST /v1/scheduling/scan`. Agent không gọi trực tiếp DB của `core-backend` hay `storage/duckdb`.
- **Tách bạch Solver Deterministic và LLM Synthesizer:**
  - `solver.py` (Deterministic Python): Quét khoảng `[search_from_utc, search_to_utc]` theo bước nhảy 15 phút, loại bỏ 100% slot vi phạm `ChangeFreeze` hoặc `REDUNDANCY_N_PLUS_1_LOSS`.
  - Chấm điểm từng slot hợp lệ theo công thức:
    - `score = 100 - (soft_conflict_penalty * 20) - (blast_radius_count * 2) + (batch_consolidation_bonus * 15) + (preferred_hour_bonus * 25)`
    - Với `urgency = 'URGENT'`, cộng thêm `earliness_bonus` giảm dần theo thời gian trễ để ưu tiên slot an toàn sớm nhất (phục vụ cả xử lý gấp và live demo).
  - Chọn **Top-3** slot có điểm cao nhất và cách nhau tối thiểu 30 phút (hoặc khác ngày) để Operator có lựa chọn thực tế.
  - Nếu **0 slot hợp lệ** → trả về `status = 'ABSTAINED'` kèm `abstain_reason` nêu rõ ràng buộc nào đã chặn toàn bộ dải tìm kiếm.
  - `consolidator.py` (Proactive Scan): Nhóm các recurring/flapping alerts (trong 7–30 ngày) và các PM/Ticket sắp tới theo cùng `rack_id` / `room_id`, rồi gọi `solver.py` tìm 1 batch window chung.
  - `synthesizer.py` (LLM + RAG): Dùng `KnowledgeRetriever` (Qdrant) tìm runbook/lịch sử xử lý tương tự để viết `rationale` (tiếng Việt/Anh rõ ràng), `checklist_draft[]`, và `citations[]`. Nếu LLM timeout/lỗi hoặc thiếu provider, dùng **deterministic template fallback** (`fallback_used = true`), đảm bảo không bao giờ sập luồng đề xuất.

### 6.2. Acceptance Gates cho Eval Suite (`tests/`)
- `0%` vi phạm `HARD_BLOCK` trong mọi `candidate_slots[]` trả về trên bộ test kịch bản Change Freeze + N+1 PDU A/B.
- `>= 90%` độ chính xác Top-1 slot trên tập test synthetic DC scenarios (gom batch, `ROUTINE` vs `URGENT`, `SCHEDULING_DC_TIMEZONE = Asia/Ho_Chi_Minh`).
- `100%` `abstain` đúng khi toàn bộ cửa sổ bị khóa bởi Change Freeze.
- `100%` fallback thành công khi `llm=None`.

---

## 7. Public REST API (`scheduling-v1.openapi.yaml`)

Mọi endpoint mutation đều yêu cầu header `Idempotency-Key`, trả về RFC Problem Details (`400`, `401`, `403`, `404`, `409`) và bọc response trong envelope chuẩn `core-api-baseline.openapi.yaml` (`schema_version: "1.0"`).

| Method & Path | Permission | Mục đích & Ghi chú |
| --- | --- | --- |
| `GET /api/v1/scheduling/policy` | `scheduling:read` | Lấy cấu hình `preferred_hours`, `timezone` (read-only từ env `SCHEDULING_DC_TIMEZONE`), concurrency của DC. |
| `PUT /api/v1/scheduling/policy` | `scheduling:manage` | Cập nhật policy của DC (`AuditFactV2`). |
| `GET /api/v1/scheduling/change-freezes` | `scheduling:read` | Liệt kê Change Freeze (filter `site_id`, `status`, `from`, `to`). |
| `POST /api/v1/scheduling/change-freezes` | `scheduling:manage` | Tạo Change Freeze mới (`Idempotency-Key`). |
| `POST /api/v1/scheduling/change-freezes/{freeze_id}/cancel` | `scheduling:manage` | Hủy Change Freeze (`reason`, `AuditFactV2`). |
| `GET /api/v1/scheduling/windows` | `scheduling:read` | Liệt kê Maintenance Windows (filter `site_id`, `room_id`, `rack_id`, `asset_id`, `status`, `from`, `to`). |
| `POST /api/v1/scheduling/windows/preview` | `scheduling:read` | Dry-run kiểm tra `HARD_BLOCK` (N+1, Change Freeze) & `SOFT_WARNING` trước khi tạo. |
| `POST /api/v1/scheduling/windows` | `scheduling:manage` *(+`scheduling:override` nếu override)* | Tạo Maintenance Window. Trả `409` kèm `conflicts[]` nếu dính `HARD_BLOCK` mà không có override hợp lệ. |
| `POST /api/v1/scheduling/windows/{window_id}/extend` | `scheduling:manage` *(+`scheduling:override` nếu dính Freeze mới)* | Gia hạn `ends_at_utc` cho window `SCHEDULED\|ACTIVE` (cập nhật Restate timer). |
| `POST /api/v1/scheduling/windows/{window_id}/end-early` | `scheduling:manage` | Đóng sớm window `ACTIVE` và kích hoạt ngay `reconcileClosedWindow()`. |
| `POST /api/v1/scheduling/windows/{window_id}/cancel` | `scheduling:manage` | Hủy window (`reason`); nếu đang `ACTIVE` sẽ kích hoạt reconciliation. |
| `GET /api/v1/scheduling/pm-schedules` | `scheduling:read` | Liệt kê mẫu lịch bảo trì định kỳ. |
| `POST /api/v1/scheduling/pm-schedules` | `scheduling:manage` | Tạo lịch PM định kỳ (`rrule`, `lead_time_minutes`, `overlap_policy`, `checklist_template[]`; tính theo `SCHEDULING_DC_TIMEZONE`). |
| `PATCH /api/v1/scheduling/pm-schedules/{schedule_id}` | `scheduling:manage` | Cập nhật hoặc `PAUSE` / `RESUME` / `ARCHIVE` lịch PM. |
| `GET /api/v1/scheduling/pm-schedules/{schedule_id}/occurrences` | `scheduling:read` | Xem lịch sử các kỳ bảo trì (`MATERIALIZED`, `OVERDUE`, `BLOCKED_CONFLICT`, `COMPLETED`). |
| `GET /api/v1/scheduling/proposals` | `scheduling:read` | Danh sách `ScheduleProposal` (filter `status`, `trigger_source`, `incident_id`). |
| `POST /api/v1/scheduling/proposals/request` | `scheduling:manage` | On-Demand: yêu cầu Scheduling Agent đề xuất Top-3 slot (`urgency: ROUTINE\|URGENT`). |
| `POST /api/v1/scheduling/proposals/scan` | `scheduling:manage` | **Run Scan Now**: kích hoạt ngay Proactive Scan tìm batch/recurring proposal. |
| `POST /api/v1/scheduling/proposals/callback` | Internal Service Token | Nhận kết quả `SchedulingProposalCallbackV1` từ `ai_runtime`. |
| `POST /api/v1/scheduling/proposals/{proposal_id}/approve` | `scheduling:manage` *(+`scheduling:override` nếu override)* | 1-click Approve (chọn `selected_slot_index` hoặc chỉnh giờ) → sinh Window + optional Activity/Ticket. |
| `POST /api/v1/scheduling/proposals/{proposal_id}/reject` | `scheduling:manage` | Từ chối proposal kèm `rejected_reason`. |

---

## 8. Frontend Handoff (`ar-imms-frontend`) & Kịch bản Live Demo 5 phút

> **Lưu ý tiên quyết từ Review 01:** Cần đồng bộ các điểm lệch hợp đồng FE ↔ BE ở `Maintenance` (`PATCH` steps, `steps[]`, `RESOLVED_CONFIRMED`) và `Blast Radius` (`impacted[]`) trước hoặc song song khi nối UI Scheduling để tránh crash luồng War Room.

### 8.1. Các màn hình & Component cần bổ sung ở FE
1. **Trang `/scheduling` (Scheduling Hub — 4 Tabs):**
   - **Windows & Calendar Timeline:** Xem lịch theo Ngày/Tuần + bảng `MaintenanceWindow` (`SCHEDULED`, `ACTIVE`, `COMPLETED`), nút `Create Window`, `Extend`, `End Early`, hiển thị badge `Suppressed Alerts` và `Reconciled Alerts`.
   - **Recurring PM Schedules:** Form tạo lịch lặp (chọn tần suất, hiển thị badge múi giờ cố định `UTC+7 / Asia/Ho_Chi_Minh` không cần dropdown chọn timezone, checklist mẫu, `overlap_policy`), bảng theo dõi kỳ `OVERDUE` / `BLOCKED_CONFLICT`.
   - **Change Freezes:** Quản lý cửa sổ cấm thay đổi theo Site/Room/Rack.
   - **AI Proposal Inbox:** Nút **`Run Scan Now`**, danh sách `ScheduleProposal` hiện rõ **Top-3 Candidate Slots** kèm điểm, Blast Radius, cờ `abstain`/`fallback`, checklist draft và nút **1-click `Approve`** (cho chỉnh giờ).
2. **Tích hợp War Room & Asset Detail:**
   - Nút **"Propose Maintenance Schedule"** ngay trong Incident War Room (`urgency: URGENT | ROUTINE`) để gọi thẳng `POST /scheduling/proposals/request`.
3. **Conflict & Override Modal:**
   - Khi API trả `409 Conflict` với `conflicts[]`, hiển thị rõ nhánh `ChangeFreeze` hoặc `REDUNDANCY_N_PLUS_1_LOSS` (VD: *"PDU-A đang bảo trì cùng lúc với PDU-B, sẽ làm mất nguồn Server-01"*). Chỉ user có quyền `scheduling:override` mới thấy khu vực nhập `override_reason` + tick xác nhận Override.

### 8.2. Kịch bản Live Demo 5 phút (End-to-End)
1. **Phút 1 — Guardrail N+1 cứu sập nguồn:** Tạo Window cho `PDU-A` (thành công). Tạo tiếp Window trùng giờ cho `PDU-B` cùng cấp nguồn `Node-01` → hệ thống chặn cứng `409` chỉ rõ mất dự phòng N+1 trên `Node-01`.
2. **Phút 2 — AI Proposal & 1-Click Approve:** Bấm **`Run Scan Now`** (hoặc bấm `Propose Schedule` từ một Incident có alert lặp lại) → Agent trả về `ScheduleProposal` với Top-3 slot an toàn + checklist draft → Operator chọn slot `URGENT` (bắt đầu sau 1 phút) và bấm **1-click `Approve`**.
3. **Phút 3 — Auto-Suppress không mất dấu:** Khi Window chuyển `ACTIVE`, bắn alert giả lập vào `Node-01` → Alert vẫn hiện trong Monitoring với badge `SCHEDULED_WINDOW`, **không** mở Incident mới, không đánh thức trực ca.
4. **Phút 4 — Post-Window Reconciliation:** Bấm **`End Early`** đóng Window (trong khi alert vẫn `firing`) → hệ thống lập tức đối soát và **tạo Incident ngay lập tức** (chứng minh không bao giờ bỏ sót sự cố kéo dài quá giờ bảo trì).
5. **Phút 5 — Change Freeze Override Audit:** Thử tạo Window đè lên `ChangeFreeze` → bị chặn `409`; dùng tài khoản `IT_ADMIN` nhập `override_reason` → thông qua và mở trang Audit chứng minh bản ghi `AuditFactV2` bất biến.

---

## 9. RBAC, Audit (`AuditFactV2`) & Checklist Golden Rules

### 9.1. Ma trận quyền IAM (`permission-catalog.ts` & `role-permissions.ts`)
- `scheduling:read`: Cấp cho `IT_ADMIN`, `OPERATOR`, `TECHNICIAN` (kỹ thuật viên hiện trường/kính AR xem được lịch bảo trì & Change Freeze).
- `scheduling:manage`: Cấp cho `IT_ADMIN`, `OPERATOR`.
- `scheduling:override`: Chỉ cấp mặc định cho `IT_ADMIN` (có thể cấp lẻ cho Senior Operator qua `additionalPermissions`).

### 9.2. Danh mục `AuditFactV2` bắt buộc
- `SCHEDULING_POLICY_UPDATED`
- `SCHEDULING_CHANGE_FREEZE_CREATED`, `SCHEDULING_CHANGE_FREEZE_CANCELLED`
- `SCHEDULING_WINDOW_CREATED`, `SCHEDULING_WINDOW_ACTIVATED`, `SCHEDULING_WINDOW_EXTENDED`, `SCHEDULING_WINDOW_COMPLETED`, `SCHEDULING_WINDOW_CANCELLED`, `SCHEDULING_WINDOW_RECONCILED`
- `SCHEDULING_HARD_BLOCK_OVERRIDDEN`
- `SCHEDULING_PM_SCHEDULE_CREATED`, `SCHEDULING_PM_SCHEDULE_UPDATED`, `SCHEDULING_PM_OCCURRENCE_MATERIALIZED`, `SCHEDULING_PM_OCCURRENCE_BLOCKED_CONFLICT`, `SCHEDULING_PM_OCCURRENCE_SKIPPED_OVERLAP`
- `SCHEDULING_PROPOSAL_REQUESTED`, `SCHEDULING_PROPOSAL_APPROVED`, `SCHEDULING_PROPOSAL_REJECTED`

### 9.3. Kiểm tra Data & API Contract Golden Rules
- **Boundary Decoupling:** Tách riêng Mongo schemas (`infrastructure/mongodb/`), Domain records (`domain/`), và OpenAPI/Outbox v1 contracts (`contracts/`).
- **Additive-Only:** Không sửa/xóa trường cũ trên `MaintenanceActivity` hay `NormalizedAlertRecord`.
- **No Generic Blobs / No Boolean Traps:** Dùng explicit enums (`status`, `scope_type`, `source`, `urgency`, `overlap_policy`) và explicit nullability (`null` giữ nguyên, không ép thành `""` hay `0`).
- **UTC & Opaque IDs:** Mọi timestamp lưu DB và truyền qua API đều ở UTC (`ISO-8601 Z`); logic lặp lịch dùng 1 biến môi trường `SCHEDULING_DC_TIMEZONE` (`Asia/Ho_Chi_Minh`) cho toàn DC; mọi ID dùng string prefix (`pol-*`, `win-*`, `frz-*`, `pms-*`, `pmo-*`, `prp-*`).
