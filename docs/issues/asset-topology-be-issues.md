# Backend Issues & Contract Drift Report — Asset & Topology API

- **Environment probed:** `https://ar-imms-ovh-sg-01.tailfd1840.ts.net`
- **Reference contract:** [`docs/shared/contracts/openapi/asset-topology.openapi.yaml`](../shared/contracts/openapi/asset-topology.openapi.yaml)
- **Verification date:** 2026-12-07

---

## 1. [HIGH] `PATCH /racks/{rack_id}/location` trả `404` cho Rack chưa được đặt (`current_location: null`)

- **Status:** Fixed (an unplaced Rack can now be placed with the destination Room's `If-Match`; no source ETag is required).
- **Endpoint:** `PATCH /api/v1/asset-topology/racks/{rack_id}/location`
- **Mức độ:** Blocker (không thể kéo/di chuyển Rack từ Unmapped Assets drawer đặt vào Room mới)
- **Bằng chứng live:**
  - `GET /api/v1/asset-topology/racks` trả về rack `0584296b-626e-4da1-9993-15f491d0f905` (`E2E-P5-Rack-593285`) với `current_location: null`.
  - `GET /api/v1/asset-topology/racks/0584296b-626e-4da1-9993-15f491d0f905` trả về `200 OK`.
  - Gọi `PATCH /api/v1/asset-topology/racks/0584296b-626e-4da1-9993-15f491d0f905/location` với header `If-Match: "1"` và body:
    ```json
    {
      "room_id": "f5654ad7-05a3-41cc-a688-5944a5ce647f",
      "column": 0,
      "row": 0,
      "rotation": 0
    }
    ```
  - **Response thực tế (`404`):**
    - `request_id`: `7bf992a5-502c-4a95-8ad4-670ea6bce5a5`
    ```json
    {
      "type": "about:blank",
      "title": "Not Found",
      "status": 404,
      "detail": "Rack was not found",
      "instance": "/api/v1/asset-topology/racks/0584296b-626e-4da1-9993-15f491d0f905/location",
      "code": "NOT_FOUND",
      "request_id": "7bf992a5-502c-4a95-8ad4-670ea6bce5a5"
    }
    ```
- **Nguyên nhân nghi vấn:** Query tìm rack khi `PATCH /location` có thể đang `INNER JOIN` bảng active location nên rack chưa có `current_location` bị loại khỏi kết quả và báo `Rack was not found`.
- **Behavior mong muốn:** Theo OpenAPI `moveRack`, khi rack đang `unplaced` (`current_location === null`), `PATCH /racks/{rack_id}/location` với `If-Match` của destination room hợp lệ phải đặt rack vào ô mới và trả `200 OK` (không yêu cầu `If-Match-Source`).

---

## 2. [HIGH] `GET /qr/{value}` trả `camelCase` thay vì `snake_case` như OpenAPI

- **Status:** Fixed (QR resolution now serializes Asset and Rack targets using the OpenAPI snake_case fields).
- **Endpoint:** `GET /api/v1/asset-topology/qr/{value}`
- **Mức độ:** High (làm FE hiểu nhầm Asset/Rack đang đặt thành `Unplaced (in drawer)`)
- **Bằng chứng live:**
  1. **Rack đang đặt** (`1518d208-bdcb-49a1-beeb-d9376d006719`, `GET /racks/{id}` trả `current_location` hợp lệ):
     - `request_id`: `0c22de9c-4664-40de-87b5-3192241464be`
     ```json
     {
       "data": {
         "target_type": "rack",
         "target_id": "1518d208-bdcb-49a1-beeb-d9376d006719",
         "target": {
           "id": "1518d208-bdcb-49a1-beeb-d9376d006719",
           "name": "E2E-P4-Rack-354457",
           "uCapacity": 42,
           "currentLocation": {
             "roomId": "f5654ad7-05a3-41cc-a688-5944a5ce647f",
             "column": 1,
             "row": 1,
             "rotation": 0
           }
         }
       }
     }
     ```
  2. **Asset đang đặt** (`0048ab53-84a3-48cc-ab18-7ce94f2c20c7`, `GET /assets/{id}` trả `current_placement` hợp lệ):
     - `request_id`: `db778d44-6d66-49cb-b15c-d11e27b50f58`
     ```json
     {
       "data": {
         "target_type": "asset",
         "target_id": "0048ab53-84a3-48cc-ab18-7ce94f2c20c7",
         "target": {
           "id": "0048ab53-84a3-48cc-ab18-7ce94f2c20c7",
           "name": "test ne",
           "assetTypeId": "type-node",
           "lifecycleState": "ACTIVE",
           "currentPlacement": {
             "rackId": "9cd41b64-8ca2-4fc7-82be-b714173b1c65",
             "uPosition": 2
           }
         }
       }
     }
     ```
- **Behavior mong muốn (theo OpenAPI `QrResolutionResponse`):**
  - Rack `target` sử dụng schema `RackResponse`: `u_capacity`, `location_label`, `current_location` (`room_id`, `column`, `row`, `rotation`).
  - Asset `target` sử dụng schema `AssetReference`: `asset_type` (`"NODE"`), `lifecycle_state`, `current_placement` (`rack_id`, `u_position`).
- **Workaround phía FE hiện tại:** FE đã bổ sung lớp normalize đọc được cả `snake_case` lẫn `camelCase` trong khi chờ BE đồng bộ serializer theo OpenAPI.

---

## 3. [MEDIUM] Không có API / field đọc lại active QR mapping sau khi reload trang

- **Status:** Fixed (`GET /assets/{asset_id}/qr` and `GET /racks/{rack_id}/qr` now return the active mapping; otherwise they return `404`).
- **Endpoints liên quan:** `GET /assets/{asset_id}`, `GET /racks/{rack_id}`, `GET /assets/{asset_id}/qr`, `GET /racks/{rack_id}/qr`
- **Bằng chứng live:**
  - `GET /api/v1/asset-topology/racks/{id}/qr` → `404 Cannot GET ...` (`request_id: b41a44f8-e70a-4e5b-88f6-38a5badf7569`).
  - `GET /api/v1/asset-topology/assets/{id}/qr` → `404 Cannot GET ...` (`request_id: acdcd78d-a803-4b30-9f38-4b03d77a372a`).
  - `GET /assets/{id}` và `GET /racks/{id}` hiện không trả `active_qr` / `qr_value`.
- **Hệ quả:** Sau khi user gắn QR thành công (`POST .../qr`) và reload trình duyệt, FE không có nguồn dữ liệu server nào để biết Asset/Rack đó đang có active QR token nào và hiển thị lại ảnh QR hoặc cho biết trạng thái đã có QR ở Bulk Export.
- **Behavior mong muốn:**
  - Bổ sung `GET /api/v1/asset-topology/assets/{asset_id}/qr` và `GET /api/v1/asset-topology/racks/{rack_id}/qr` (trả `QrMappingEnvelope` khi đang có active QR, hoặc `404` / `null` khi chưa gắn), **hoặc** trả thêm field `active_qr` trong `Asset` / `RackResponse` để đồng bộ đa thiết bị và sau reload.

---

## 4. [MEDIUM] Thiếu API liệt kê Retired Rooms

- **Status:** Fixed (`GET /sites/{site_id}/rooms?status=RETIRED` lists retired Rooms; omitting status still lists active Rooms).
- **Endpoint:** `GET /api/v1/asset-topology/sites/{site_id}/rooms`
- **Bằng chứng live:**
  - Theo OpenAPI, `GET /sites/{site_id}/rooms` chỉ trả Active Rooms và loại bỏ Retired Rooms.
  - Thử lọc `?status=RETIRED` trả `400 VALIDATION_ERROR` (`UNKNOWN_FIELD`, `request_id: 709c8a60-f83b-41e8-a608-11de1843d025`). `?include_retired=true` bị bỏ qua/không trả retired rooms.
- **Hệ quả:** Hiện chỉ xem lại được chi tiết 1 Retired Room nếu FE biết trước `room_id` (`GET /rooms/{room_id}`), nên tab **Retired Assets → Retired Rooms** trên FE chưa thể liệt kê các room đã retire từ server.
- **Behavior mong muốn:** Hỗ trợ query param `status=ACTIVE|RETIRED` (hoặc `include_retired=true`) trên `GET /sites/{site_id}/rooms`, hoặc bổ sung `GET /api/v1/asset-topology/rooms?status=RETIRED`.

---

## 5. [HIGH] `GET /node-lifecycle-operations` trả `500 INTERNAL_SERVER_ERROR`

- **Status:** Fixed in `fix/node-lifecycle-query-validation`; regression test verifies `200 OK` when `limit` is omitted.
- **Endpoint:** `GET /api/v1/asset-topology/node-lifecycle-operations?limit=50`
- **Mức độ:** High (Admin không thể liệt kê pending Fleet gate operations để retry sau `503`)
- **Bằng chứng live:**
  - Đã ghi nhận trước đó và kiểm tra lại trong Phase 6: trả `500 INTERNAL_SERVER_ERROR` (`request_id: f25bcfcb-610f-49cc-8d05-aa890ead72af`).
- **Behavior mong muốn:** Trả `200 OK` theo schema `NodeLifecycleOperationsEnvelope` (`{ "data": { "items": [...] } }`).
