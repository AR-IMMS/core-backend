# Session Handoff — Incident & Maintenance Hardening (Vì sao sản phẩm chưa đảm bảo & Checklist)

- **Ngày cập nhật:** 2026-12-25
- **Nguồn đối chiếu:** `core-backend/docs/shared/reviews/review-01-dc-ops-engineer-2026-12-22.md` (Điểm tổng thể: **4.3 / 10**, Verdict: **Chưa dám dùng**)
- **Trạng thái nhánh hiện tại (chưa push):**
  - `core-backend`: nhánh `epic/incident-maintenance-hardening` (tách từ `dev` @ `ebd1269`), gồm 3 commits đã qua Tech Lead review (`2672147`, `fc98958`, `8fe9b53`).
  - `ar-imms-data-platform`: nhánh `main`, gồm 2 commits mới nhất đã qua Tech Lead review (`5618b63`, `84d3e1a`).
- **Chiến lược nhánh:** mọi fix Incident & Maintenance merge vào `epic/incident-maintenance-hardening` trước, sau đó mới merge vào `dev`.

---

## 1. Vì sao sản phẩm chưa đảm bảo (Góc nhìn Senior DC Ops Engineer)

### 3 lý do sống còn khiến khách hàng chưa dám xuống tiền (từ Review 01)

1. **Đứt gãy hợp đồng runtime ở luồng lõi (FE ↔ BE):** Các màn hình Maintenance & Blast Radius trên Web Dashboard lệch HTTP method, payload schema và response shape so với `core-backend`, gây lỗi `400`/`404` hoặc crash `undefined.map()`.
2. **Mù tầng vật lý DC & thiếu kênh báo động ra ngoài:** Chưa có SNMP/IPMI/Redfish/Syslog/Modbus cho Switch/PDU/UPS/BMC/CRAC; AI loại bỏ `PDU`/`powered_by` khỏi RCA; không có outbound paging/webhook.
3. **AI SRE chưa vượt release gate & thiếu ngữ cảnh thay đổi:** `rca_top1=45.73% < 60%`, `normal_FPR=28.57% > 25%`, `citation_groundedness=N/A`, và `EventsQueryClient=None`.

### Cây vấn đề theo từng tính năng (tập trung Incident & Maintenance)

#### A. Monitoring & Alerting
- `[CÒN THIẾU]` Không có Outbound Paging/Webhook (Slack, Teams, PagerDuty, Telegram, SMS, Email) → 2h sáng không ai biết sự cố nếu không mở tab Web.
- `[CÒN THIẾU]` Không có Scheduled Maintenance Window (mute theo lịch `starts_at..ends_at`, scope Site/Room/Rack/Asset); hiện chỉ mute bằng manual `lifecycle_state === 'MAINTENANCE'`.
- `[ĐÃ XỬ LÝ - fc98958]` Alert bị suppress trong `MAINTENANCE` trước đây bị drop mất dấu → nay đã persist vào `monitoring_alerts` với `suppressed=true`, `suppression_reason='MAINTENANCE'`, và xử lý chuẩn `resolved` cho incident đang mở.
- `[CÒN THIẾU]` Thiếu PromQL Proxy (`GET /api/v1/monitoring/telemetry/query_range`) cho War Room & kính AR vẽ sparkline; phải phụ thuộc iframe Grafana rời.
- `[CÒN THIẾU]` `GET /api/v1/monitoring/alerts` thiếu filter `search`, `from`/`to`, `room_id`, `rack_id`, `sort`.

#### B. Incident Management & War Room (Trải nghiệm 2h sáng)
- `[CÒN THIẾU]` Không có `bulk-dismiss` xử lý bão alert; `GET /api/v1/incidents` thiếu `search`, `from`/`to`, `room_id`, `rack_id`, `sort`.
- `[CÒN THIẾU]` Luồng tạo Ticket từ War Room rườm rà (~6–8 click), Ticket Draft giữ trong React `useState` (F5 là mất), FE chưa nối `POST /tickets/from-reviewed-draft`.
- `[CÒN THIẾU]` Tab Blast Radius crash runtime trên FE (`impacted_nodes` vs `impacted` từ BE).
- `[CÒN THIẾU]` FE khóa `canResolve` chỉ ở `VERIFYING` (BE cho phép resolve từ `OPEN|INVESTIGATING|REMEDIATING|VERIFYING`); chưa nối nút AI Retry (`POST /investigate`) & Feedback (`POST /feedback`).
- `[ĐÃ XỬ LÝ - 2672147]` Role `TECHNICIAN` trước đây thiếu `incident:read` (kỹ thuật viên đeo kính AR/đi sàn dính `403`) → đã bổ sung vào baseline kèm MongoDB migration gỡ duplicate grant. *(Lưu ý: `fleet:read` đã có sẵn; `fleet:ops:execute` giữ nguyên không cấp để đảm bảo least privilege.)*

#### C. AI SRE & Data Pipeline (Độ tin cậy)
- `[CÒN THIẾU]` Chưa vượt eval gate (`rca_top1=45.73% < 60%`, `normal_FPR=28.57% > 25%` trên cỡ mẫu `n=7`, `citation_groundedness=N/A` vì chưa benchmark thật có RAG+LLM).
- `[CÒN THIẾU]` `EventsQueryClient=None` trong `snapshot_builder/provider.py` → AI mù hoàn toàn trước thay đổi deploy/config/maintenance gần nhất.
- `[CÒN THIẾU]` Loại bỏ `PDU`/`powered_by` khỏi DP/RCA → bỏ sót lỗi nhảy nguồn PDU kinh điển; thiếu lịch sử sự cố cũ của node và mini-sparkline trong brief.
- `[ĐÃ XỬ LÝ - 5618b63]` Pipeline trước đây hardcode `lag_s=0.0` (stream chết vẫn báo `ok`) → nay đã tính `lag_s` thật theo horizon end và truyền `staleness_s`.
- `[ĐÃ XỬ LÝ - 8fe9b53, 84d3e1a]` Callback trước đây cắt `observed`/`baseline`, hardcode token=0 và `risk="LOW"` → nay đã giữ `observed`/`baseline` (đồng bộ cả `submitInvestigationSchema`), ghi token thật, map `stale`, và phân loại `LOW`/`MEDIUM`/`HIGH`.
- `[CÒN THIẾU - FE]` `ai-investigation-tab.tsx` vẫn ẩn `status` (`ok|degraded|abstain`), `rag_abstained`, `abstain_reason`, `citations`, `timeline`.

#### D. Maintenance Execution & Day-2 Ops
- `[CÒN THIẾU - FE↔BE CRASH]` Đứt hợp đồng nặng trên Web UI:
  - Record Step: FE gọi `POST` + `status: 'DONE'` + `evidence_refs` vs BE `PATCH` + `COMPLETED` (`z.strictObject`) → `404`/`400`.
  - Create Activity: FE gửi `checklist`, `runbook_ref`, nhầm `asset_refs` vào `asset_ids` vs BE nhận `steps`, `requires_asset_lock`, `assigned_to` → `400`.
  - Complete Activity: FE gửi `RESOLVED`/`NO_ACTION_NEEDED`, `summary`, `evidence_refs` vs BE nhận `RESOLVED_CONFIRMED`/`NO_ACTION`, `outcome_note` → `400`.
  - Response shape: FE đọc `activity.checklist.map(...)` vs BE trả `steps[]` → crash `TypeError`.
  - Nút `Abort` lệch quyền (`maintenance:execute` trên FE vs `maintenance:manage` ở BE) → Technician bấm dính `403`, Operator không thấy nút.
  - Nút `Start` chạy thẳng không có modal confirm → dễ bấm nhầm khóa asset & mute alert.
- `[CÒN THIẾU]` Chỉ có Maintenance 1 lần gắn cứng `ticket_id`, chưa có bảo trì phòng ngừa định kỳ (Recurring PM / cron / RRULE) và chưa có `scheduled_start_at`/`scheduled_end_at`.
- `[CÒN THIẾU]` Thiếu Shift Handover (bàn giao ca trực), Global Quick Search (`Ctrl+K` theo IP/BMC IP/Rack-U/Asset Tag), báo cáo SLA/MTTR/MTTA, Health Rollup theo Site/Room/Rack, và QR endpoint thiếu `agent_id`/`manufacturer_serial_number`/alert+incident counts.

#### E. Enterprise, Hardware & Production Readiness (Blocker nền tảng)
- `[CÒN THIẾU]` Telemetry Agent thiếu SNMP, IPMI/Redfish, Syslog, Modbus/BACnet; Asset Type chỉ có `NODE|PDU|COOLING` (thiếu Switch/Router/UPS/Storage/Firewall, IP/BMC IP/U-height).
- `[CÒN THIẾU]` Audit export (`GET /api/v1/audit/events`) giới hạn `page_size <= 100`, chưa có stream export toàn dải ngày; FE chưa có trang `/audit`.
- `[CÒN THIẾU]` OIDC `pendingStates` lưu trên RAM (`Map`) → gãy SSO khi chạy `>= 2` replica; RBAC global-only (thiếu scope Site/Room, AD group mapping, 4-eyes CAB).
- `[CÒN THIẾU]` `ar-imms-infra/deploy/compose.production.yaml` thiếu `sre-agent`/`ai-runtime`, `qdrant`, LGTM stack và backup tự động cho Restate/Zammad Postgres; thiếu PWA/offline queue cho tablet hiện trường.

---

## 2. Phân loại những gì còn thiếu

### Must-have (Thiếu là chưa dám dùng thật)

| Hạng mục còn thiếu | Mảng | Rủi ro nếu thiếu |
| --- | --- | --- |
| Vá đồng bộ hợp đồng FE ↔ BE cho Maintenance & Blast Radius | FE / API | Bấm tạo/tick/hoàn tất bảo trì lỗi `400`/`404` hoặc crash runtime `undefined.map()`. |
| Kênh cảnh báo ra ngoài (Outbound Paging & Webhook) | BE / Infra | 2h sáng không ai biết sự cố nếu không ngồi canh tab Web. |
| Thu thập phần cứng DC (SNMP, IPMI/Redfish, Syslog) & mở rộng Asset Type | Infra / Agent / BE | Mù toàn bộ sự cố PDU, UPS, Switch ToR, BMC/iDRAC/iLO, CRAC. |
| Cửa sổ bảo trì theo lịch (Scheduled Maintenance Windows) | BE / FE | Không đặt lịch mute trước theo Rack/Room/Asset được *(phần persist suppressed alert đã xong ở `fc98958`)*. |
| Modal confirm cho nút `Start` & đồng bộ quyền nút `Abort` | FE | Dễ bấm nhầm khóa asset/mute alert lúc 2h sáng; Technician bấm `Abort` bị `403`. |
| Hiển thị `ok/degraded/abstain`, `citations`, `timeline` & kéo AI vượt eval gate | Data/AI / FE | Với `rca_top1=45.73%` và `FPR=28.57%`, người trực không thấy căn cứ/độ tin cậy để hành động an toàn. |
| Production stack hoàn chỉnh (AI Runtime, Qdrant, LGTM, OIDC state lưu DB/Redis, backup) | Infra / BE | Không vận hành production đa replica và thiếu observability/AI. |

### Should-have (Cần để vận hành & cạnh tranh)

| Hạng mục còn thiếu | Mảng | Giá trị thực chiến |
| --- | --- | --- |
| Filter/search/sort cho Incidents & Alerts + `bulk-dismiss` | BE | Triage nhanh và xử lý bão alert. |
| Lưu bền vững Ticket Draft & luồng tạo Ticket ngắn gọn trong War Room | BE / FE | F5 không mất draft, giảm thao tác lúc sự cố. |
| Bàn giao ca trực (Shift Handover) & lịch trực On-Call | BE / FE | Tổng hợp bàn giao cuối ca 12 tiếng. |
| Bảo trì phòng ngừa định kỳ (Recurring PM / cron / RRULE) | BE / FE | Tự động sinh việc kiểm tra UPS/CRAC/firmware định kỳ. |
| Global Quick Search (`Ctrl+K`) theo IP, BMC IP, Serial, Asset Tag, Rack-U | BE / FE | Tìm ngay thiết bị + alert + ticket trong vài giây. |
| Health Rollup theo Site/Room/Rack + PromQL Proxy + hoàn thiện QR endpoint | BE / FE | Tô màu tủ rack 2D/AR, vẽ sparkline không phụ thuộc iframe Grafana, giảm round-trip AR. |
| `EventsQueryClient` thật + lịch sử sự cố node + bật lại `PDU`/`powered_by` trong RCA | Data/AI | Cung cấp ngữ cảnh thay đổi & nguồn điện để kéo `rca_top1 >= 60%`. |
| Stream Audit Export vượt 100 dòng + trang `/audit` + báo cáo SLA/MTTR | BE / FE | Phục vụ audit ISO 27001/SOC2 và báo cáo quản lý. |
| RBAC theo Site/Room + AD/OIDC group mapping + 4-eyes CAB + đồng bộ NetBox/bulk CSV | BE / Infra | Đáp ứng quy mô DC lớn và phân quyền đa site. |

### Nice-to-have (Điểm cộng)

| Hạng mục còn thiếu | Mảng | Giá trị thực chiến |
| --- | --- | --- |
| PWA + Offline Mutation Queue cho Tablet/Mobile hiện trường | FE | Không mất thao tác tick checklist/upload ảnh khi rớt Wi-Fi hành lang tủ kín. |
| Mini-sparkline trước-sau nhúng trực tiếp trong `IncidentBrief` | Data/AI / FE | Đọc hiểu sự cố nhanh hơn trong War Room. |
| Hỗ trợ thêm ITSM ngoài Zammad (Jira/ServiceNow) & Vault/KMS động | Infra / BE | Giảm rào cản tích hợp vào ngân hàng/telco. |

---

## 3. Checklist triển khai (Ưu tiên BE / Data / AI, độc lập ít ảnh hưởng)

### Nhóm 1 — Quick wins (4/4 DONE)
- [x] **[BE · IAM]** Thêm `incident:read` vào baseline `TECHNICIAN` + MongoDB migration gỡ duplicate grant (`2672147`).
- [x] **[BE · Monitoring]** Lưu alert bị suppress trong `MAINTENANCE` thay vì drop + xử lý chuẩn `resolved` trong `MAINTENANCE` (`fc98958`).
- [x] **[Data/AI · Pipeline]** Tính `lag_s` thật theo horizon end thay vì hardcode `0.0` + truyền `staleness_s` (`5618b63`).
- [x] **[Data/AI · Callback + BE Incidents]** Giữ đủ `observed`/`baseline` trên timeline (đồng bộ `submitInvestigationSchema`), ghi token usage thật, map trạng thái `stale` và phân loại `checklist_draft[].risk` (`8fe9b53`, `84d3e1a`).

### Nhóm 2 — Cải thiện độc lập từng module (0/7 PENDING)
- [ ] **[BE · Incidents & Alerts]** Bổ sung filter/search/sort optional (`search`, `from`, `to`, `room_id`, `rack_id`, `sort`) vào `GET /api/v1/incidents` (`incidents.schemas.ts`) & `GET /api/v1/monitoring/alerts` (`monitoring.schemas.ts`) + query repos.
- [ ] **[BE · Incidents]** Thêm endpoint `POST /api/v1/incidents/bulk-dismiss` (có `Idempotency-Key` & audit).
- [ ] **[BE · Incidents]** Thêm API lưu bền vững Ticket Draft (`GET/PUT /api/v1/incidents/:id/drafts`) thay cho React `useState`.
- [ ] **[BE · Topology]** Bổ sung `agent_id`, `manufacturer_serial_number`, `active_incident_count`, `firing_alert_count` vào `GET /api/v1/asset-topology/qr/:value` (additive).
- [ ] **[BE · Audit]** Thêm endpoint stream export vượt giới hạn 100 dòng (`GET /api/v1/audit/events/export`, hỗ trợ NDJSON/CEF/CSV theo `occurred_from..to`).
- [ ] **[Data/AI · Snapshot]** Implement `EventsQueryClient` thật nối vào `snapshot_builder/provider.py` (đọc change events deploy/config/maintenance).
- [ ] **[Data/AI · Eval & RCA]** Bật lại `PDU`/`powered_by` trong RCA & chạy benchmark thật có RAG+LLM (đo `citation_groundedness`, kéo `rca_top1 >= 60%`, `FPR <= 25%`).

### Nhóm 3 — Module BE mới hoàn toàn (0/3 PENDING)
- [ ] **[BE · Notifications]** Outbound Webhook/Paging tối thiểu (`POST/GET/PATCH/DELETE /api/v1/notifications/channels` + outbox consumer bắn Slack/Telegram/PagerDuty theo severity).
- [ ] **[BE · Maintenance]** Scheduled Maintenance Windows (`CRUD /api/v1/maintenance-windows` với `starts_at`, `ends_at`, scope `site/room/rack/asset` + hook vào `ingest-alerts.use-case.ts`).
- [ ] **[BE · Monitoring]** Read-only PromQL Proxy (`GET /api/v1/monitoring/telemetry/query_range`, scoped theo `asset_ref`).

### Nhóm 4 — Blocker FE / Infra / Hardware cần phối hợp sau (ngoài ưu tiên BE-first)
- [ ] **[FE · Contract Alignment]** Sửa đồng bộ hợp đồng Maintenance (`PATCH`, `steps`, `COMPLETED`, `RESOLVED_CONFIRMED`, `outcome_note`), Blast Radius (`impacted`), quyền nút `Abort`, modal confirm cho nút `Start`, mở rộng `canResolve`, nối `POST /investigate` & `POST /feedback`, hiển thị `status`/`rag_abstained`/`abstain_reason`/`citations`/`timeline`.
- [ ] **[Agent/Infra · Hardware Collectors]** Bổ sung receiver SNMP, IPMI/Redfish, Syslog (và mở rộng Asset Type ngoài `NODE|PDU|COOLING`).
- [ ] **[BE · IAM HA]** Chuyển `oidc-auth.service.ts` `pendingStates` từ RAM `Map` sang DB/Redis.
- [ ] **[Infra · Production Wiring]** Bổ sung `sre-agent`/`ai-runtime`, `qdrant`, LGTM stack và backup tự động cho Restate/Zammad Postgres vào `compose.production.yaml`.

### Dọn dẹp nhỏ từ Tech Lead review (0/2 PENDING)
- [ ] Cập nhật `core-backend/docs/local/specs/spec-002--epic-iam-module.md` (dòng 143, 345) phản ánh `incident:read` đã vào baseline `TECHNICIAN`.
- [ ] Gom helper `_safe_nonneg_int` dùng chung trong `ar-imms-data-platform/src/ai_runtime/` thay vì lặp lại ở `llm.py`, `brief_builder.py`, `app.py`.

---

## 4. Quy ước & Lưu ý kỹ thuật cho Session tiếp theo

### Quy trình review & commit bắt buộc
- Trước khi commit phải spawn/tham vấn **Tech Lead subagent (read-only)** review diff.
- Commit atomic (<= ~400 dòng thay đổi, Conventional Commits header <= 100 chars, **không dùng `--no-verify`**); liệt kê commit breakdown (message + files) trước khi commit; không push khi chưa được yêu cầu.
- Git identity khi commit: dùng tài khoản personal `Phan Võ Đức Huy <92313201+iSenity1812@users.noreply.github.com>` qua `-c user.name="Phan Võ Đức Huy" -c user.email="92313201+iSenity1812@users.noreply.github.com"`.
- Tại `core-backend`, giữ `git add` trong sandbox và chạy riêng `git commit` với `BypassSandbox: true` để Husky (`lint-staged` + `commitlint`) không vướng lỗi MSYS `env.exe` trong sandbox.

### File dirty sẵn trong `core-backend` (KHÔNG chạm / KHÔNG commit)
- `M src/generated-fleet/google/protobuf/timestamp.ts`
- `?? docs/local/handoffs/fleet-inventory-layer1-session-handoff.md`
- `?? tests/e2e/__pycache__/`

### Các bẫy kỹ thuật đã rút kinh nghiệm
- `submitInvestigationSchema` dùng `z.strictObject` → mọi field mới từ `ar-imms-data-platform` callback phải mở ở `core-backend` trước.
- `resolveEffectivePermissions` throw nếu permission trong `additionalPermissions` trùng baseline → thêm permission vào baseline role phải kèm MongoDB `$pull` migration trên `iam_users.additionalPermissions`.
- Query boolean trong Zod dùng `z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean())`, không dùng `z.coerce.boolean()`.
- `lag_s` trong `arimms_dp` phải tính theo horizon end (`snapshot.horizons.meso.end_ms` / `micro.end_ms`) để giữ online/offline parity.

### Lệnh kiểm chứng chuẩn
- `core-backend`:
  - `pnpm run check:all`
  - `pnpm exec jest src/modules/<target>` *(chỉ định rõ đường dẫn dưới `src/` để tránh quét `.worktrees/fleet-bootstrap-installer/`)*
- `ar-imms-data-platform`:
  - `uv run --offline pytest <target_tests>`
  - `uv run --offline lint-imports`
