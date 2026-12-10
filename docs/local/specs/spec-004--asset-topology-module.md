# Asset & Topology Module Specification

**Status:** Draft for review  
**Version:** 0.2  
**Date:** 2026-10-18  
**Scope:** AR-IMMS Core backend, Asset & Topology bounded context

## 1. Purpose

Asset & Topology maintains the canonical identity and confirmed physical context of infrastructure used by AR-IMMS. It gives Agent Management, Monitoring, Incident, Maintenance, Inspection, and AR clients a stable way to refer to the same assets and locations.

This specification consolidates the agreed Flow 1 behavior and the current logical ERD direction. It does not lock final REST paths, MongoDB collection design, or implementation details that have not been reviewed.

## 2. Design principles

- Treat Asset & Topology as a P0 source of truth. Store only information with a defined owner and use.
- Keep one NestJS business module in the modular monolith. Organize it into capabilities; do not create one module per entity.
- Keep domain rules independent of NestJS, Mongoose, HTTP, and messaging.
- Other business modules reference canonical IDs and use published contracts when they need Asset & Topology data. They do not write its persistence directly.
- Preserve stable asset identity when hostname, IP, placement, Rack QR, or Agent binding changes.
- Keep Asset lifecycle separate from placement, Agent binding/connectivity, observed health, and workload/service state. The Flow 1 maintenance state is recorded on the Asset; Monitoring owns the policy for suppressing alerts during maintenance.

## 3. Scope

### 3.1 In scope

- Use the Data Center provisioned by seed/bootstrap as the root of the Flow 1 hierarchy. Admins can view it but do not create or update Data Centers through Flow 1. Manage Site → Room/Hall → Rack beneath it.
- Treat Site as the AR-IMMS concept corresponding to Building in the reference DC ERD; do not add a separate Building entity.
- Maintain a 2D Room map using physical dimensions, a generated full-cell grid, one-cell Rack coordinates, and rotation.
- Manage Rack capacity and individual Rack U positions.
- Register and maintain Asset records. The Node Asset Type is available through seed/bootstrap; an Asset Model is optional and may only reference an existing Model.
- Place, move, and unmap Assets in Rack U positions while retaining location history.
- Maintain QR identity for both Rack and Node, and support individual or bulk printable labels in both PDF and SVG.
- Retain actor, source, and timestamp attribution for material changes through the existing Audit mechanism; do not create a separate Audit store.
- Provide stable identifiers and confirmed topology/placement for other flows.

### 3.2 Out of scope

- Workload and Service registry, container/process inventory, and service dependency topology.
- Agent enrollment, credentials, heartbeat, configuration, binding ownership, unlink, and uninstall.
- Telemetry ingestion, health evaluation, alerting, and Incident lifecycle.
- Maintenance and Inspection activity workflows, checklists, findings, corrective actions, and ticket handling. Asset maintenance-state coordination follows section 5.5.
- Component-level hardware inventory such as individually tracked DIMMs, disks, NICs, and PSUs.
- Procurement, vendor lifecycle, finance, warranty management, billing, tenants, and ownership-assignment workflows unless separately approved.
- PDU, power/cooling capacity, electrical/network topology, switches, routers, storage arrays, and detailed facilities engineering.
- Region/Availability Zone/cloud hierarchy.
- 3D geometry, camera tracking, AR spatial anchors, and physical airflow simulation.

The reference DC ERD is a source of concepts, not a target schema. Include a concept only when it supports an agreed use case.

## 4. Context boundary and capabilities

Asset & Topology is one bounded context with three internal capabilities:

| Capability                        | Owns                                                                                                 | Primary outcomes                                                                                 |
| --------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **Asset Registry & Lifecycle**    | Asset identity, references to seeded Asset Type and optional Asset Model, Asset status               | Register/update/retire Asset; reference bootstrap-provisioned catalog entries                    |
| **Physical Location & Placement** | Seeded Data Center reference, Site, Room/Hall, Rack, Rack layout, Rack Units, Asset Location history | Maintain topology/map beneath the default Data Center; place, move, and unmap Asset              |
| **Physical Identification**       | QR marker mapping for Rack and Node; printable label request                                         | Generate/assign/replace/deactivate QR; resolve QR to Rack or Node; prepare single or bulk labels |

These are capability boundaries inside the module, not separate NestJS modules or deployable services.

### 4.1 External ownership

| External context         | Owns                                   | Asset & Topology interaction                                                                                   |
| ------------------------ | -------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Agent Management         | Agent identity and Agent–Node binding  | References Asset ID; public query and enrollment-eligibility contracts coordinate binding with Asset lifecycle |
| Monitoring/Observability | Telemetry and observed health          | References Asset ID and confirmed topology                                                                     |
| Maintenance              | Maintenance Activity state and records | Requests Asset state changes through an agreed public contract; Activity lifecycle rules are in section 5.5    |
| Ticket Management        | Ticket assignment                      | Provides the current-assignee check required for manual maintenance-state authorization                        |
| Incident, Inspection     | Their respective business records      | Store typed references to Asset/Rack IDs                                                                       |
| AR Client                | Camera tracking and spatial anchors    | Scans a Rack or Node QR to resolve its canonical ID; consumes topology/placement data                          |

No cross-module deep imports or direct reads/writes of another module's collections are allowed. Each module remains authoritative for its own data and rules. Asset & Topology exposes a public enrollment-eligibility command; Agent Management exposes an active-binding query. Enrollment and retirement coordinate through the existing Mongo Unit of Work: both write the Asset record in their transaction, so a write conflict forces the retried operation to recheck lifecycle and binding eligibility. This approach assumes both modules participate in the same MongoDB transaction-capable deployment; it does not introduce a distributed lock or event workflow.

## 5. Domain concepts and logical data

| Concept            | Meaning                                                                                                                 |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| **Data Center**    | Seeded default facility root for Sites; retrievable and read-only through Flow 1                                        |
| **Site**           | Managed site/building-level location within a Data Center                                                               |
| **Room/Hall**      | Rectangular floor-plan area in the current 2D map scope                                                                 |
| **Rack**           | Physical cabinet within a Room, occupying one logical Room-map cell in AT-02, with U capacity, QR marker, and lifecycle |
| **Rack Unit**      | One numbered U position within a Rack                                                                                   |
| **Asset**          | Managed physical equipment instance with a stable AR-IMMS identity; currently supported kind is a compute Node          |
| **Asset Type**     | Classification such as Node; allows an Asset to be typed before its exact Model is known                                |
| **Asset Model**    | Catalog definition with standard specifications                                                                         |
| **Asset Location** | Time-bounded placement of one Asset into exactly one Rack Unit in v1                                                    |
| **Rack Location**  | Time-bounded placement of a Rack in a Room, including its grid cell coordinates and orientation                         |
| **QR Mapping**     | Active or historical mapping from a QR value to one Rack or Asset                                                       |

### 5.1 Identity and classification

- Asset ID is the canonical stable identity.
- Asset Name is a human-readable name shown in the dashboard and Node label; it is not the canonical key.
- Serial Number is an optional manufacturer identifier; it is not the canonical key and is not assumed globally unique.
- Asset Tag is not included in v1 unless a concrete inventory/lookup use case is confirmed; it is distinct from Asset ID, Asset Name, and serial number.
- Every Asset has an Asset Type. Its Model may be unknown.
- Asset Type is immutable after registration. Descriptive updates may change the Asset Name, optional Model, and optional serial number while preserving canonical identity and Type.
- If an Asset has a Model, the Model must exist in the read-only catalog and its Type must equal the Asset's Type. The same validation applies when a Model is added or changed.
- Node Type is provisioned through seed/bootstrap; Flow 1 does not provide Type catalog CRUD. `GET /asset-models` provides read-only Model catalog entries, optionally filtered by `asset_type`; it does not create or edit catalog entries. An optional Model may be referenced only when it already exists and its Type matches the Asset Type. The endpoint returns an empty list when no Model entries are provisioned.
- The Flow 1 REST API represents the supported Type as `asset_type: "NODE"`; it does not expose the internal Asset Type ID (`type-node`). Internal Asset and Model references continue using the stable Type ID. `model_id` remains an optional reference to an already-provisioned Model.
- The Flow 1 Asset list supports opaque `cursor` and `page_size` pagination plus optional `asset_type`, `lifecycle_state`, `rack_id`, `is_placed`, and `search` filters. `is_placed=true` returns only Assets with an active Rack placement; `is_placed=false` returns only Assets without one; omitting the filter includes both. `search` performs a partial, case-insensitive match against Asset Name or manufacturer serial number. Page size defaults to 20 and is capped at 100; results remain in stable Asset ID order.
- Asset placement is tracked through Asset Location. Asset placement is 1U in v1; multi-U and multi-Rack placement are deferred until a concrete physical-device use case requires them.
- The current Flow 1 asset class is physical compute Node. Workload/Service and virtual workload inventory are not Asset types in this scope.

### 5.2 Physical topology and Room map

- Parent chain: Data Center → Site → Room/Hall → Rack.
- No Row or Aisle entity is required for the current use case. Rack requires a name at creation and exposes it in Rack reads; the API does not store row or position labels as Rack metadata.
- Room map v1 assumes a rectangular boundary with width_mm and depth_mm.
- A grid is generated from Room dimensions and grid_snap_mm; individual grid cells are not persisted. Only full cells exist: columns = floor(width_mm / grid_snap_mm) and rows = floor(depth_mm / grid_snap_mm). Remainder strips do not create partial cells.
- Rack coordinates are integer column and row indices from the Room's lower-left origin. Columns increase right and rows increase up. A coordinate anchors the lower-left cell of the unrotated one-cell footprint.
- Each Rack occupies exactly one logical grid cell in AT-02; physical width/depth are not modeled. Rotation is limited to 0, 90, 180, or 270 degrees and is retained as location metadata; it does not change one-cell occupancy.
- Core validates that the selected cell exists and is unoccupied.
- IT Admin may reserve Room grid cells as walkways. Each walkway is a sparse Room-owned coordinate containing only `column` and `row` in storage and API responses; it is not a Rack location or aisle entity, and a Rack cannot occupy a walkway cell. The map query returns walkway cells separately from Rack locations.
- Rack capacity in a Room map is derived as `total_cells - walkway_cells.length`; free Rack cells are `rack_capacity_cells - active_rack_count`. Walkways only reserve logical one-cell Rack placement; connectivity, width, and navigation are out of scope.
- Room and Room-map reads return the server-managed `layout_revision` in a quoted decimal `ETag` header (for example `ETag: "12"`) for layout write preconditions and set `Cache-Control: no-store`, because Room status and Rack details can change independently of layout revision.
- `PATCH /rooms/{room_id}` replaces the complete walkway set when `walkway_cells` is supplied; `[]` clears it and omission preserves it. Layout changes require the last-read Room ETag in `If-Match`; name-only updates do not require it. An unchanged walkway set is a no-op without a revision increment or Audit Fact.
- The client sends the ETag value unchanged and never increments it. After a successful layout change, the server increments `layout_revision` and returns the new ETag. No-op requests do not increment the revision. Rack creation, Rack move/rotation/unplacement, walkway changes, and Room layout changes use this rule. Cross-Room Rack moves send the destination Room ETag in `If-Match` and the source Room ETag in `If-Match-Source`; a successful move returns the destination ETag and the updated source revision in `ETag-Source`. Rack unplacement requires the current Room ETag when the Rack has an active location; unplacing a Rack that is already unplaced is a no-op. A stale precondition returns HTTP `412 Precondition Failed`; missing required preconditions return HTTP `428 Precondition Required`. No partial change may be committed.
- Reject duplicate or out-of-grid walkway coordinates and any walkway update that reserves a cell currently occupied by a Rack. Rack placement also rejects walkway cells. Shrinking Room dimensions must retain every Rack and walkway in the new grid; grid_snap_mm cannot change while a Rack or walkway exists.
- Rack location labels are derived from the current location using spreadsheet-style row letters from the zero-based `row` and a one-based column number (`column + 1`): `location_label = <row letter>-<column + 1>` (for example, `row: 3`, `column: 3` gives `D-4`). An unplaced Rack has no current location and returns `location_label: null`. The canonical location remains `column` and `row`.
- Developers can inspect a Room using `pnpm asset-topology:debug-room-map -- <room_id>`. The command reads the same Room-map query and confirmed placements used by the API, prints rows from top to bottom with coordinate-derived labels, and distinguishes Rack, walkway, and empty cells. Its occupancy statistics are derived from the returned grid; the command does not change layout state and reports missing Rooms or invalid map data as errors.
- Reject any grid_snap_mm change while the Room has an active Rack location. A width/depth change is allowed only if every active Rack cell remains inside the new full-cell grid; otherwise reject it without changing the Room or Rack layout.
- Rack location history is retained and queryable when a Rack moves between Rooms; a request with the same Room, cell coordinates, and rotation is a no-op and creates neither history nor an Audit Fact.
- Rack `name` is required at creation and included in Rack reads and Room-map entries. Existing Rack records without a name are migrated using their canonical Rack ID as the initial name; stored `rowLabel` and `positionInRow` fields are removed. The Rack update API permits `name` and `u_capacity`; location labels are always derived from the active Rack Location. Rack identity is immutable. Placement is created and changed through create/move operations and cleared through unplacement, which retains the Rack and its location history. Physical dimensions and QR mappings are not AT-02 update fields; QR management is covered by AT-07.
- The Rack list is ordered by canonical Rack ID and supports an optional case-insensitive partial `search` against Rack Name and `status=ACTIVE|RETIRED`; omitting `status` lists active Racks only.
- Site and active Room lists support an optional case-insensitive partial `search` against their respective names while remaining scoped to the requested parent.
- Rack location history is retained when a Rack moves between Rooms; the existing Audit mechanism records actor/source/time attribution, while topology history provides prior and current location values.
- A Room can be retired only when no Rack is currently placed in it. Retirement retains the Room and its map for history, removes it from the normal Room listing, and prevents edits or future Rack placements. Direct Room retrieval remains available and reports `RETIRED`; repeating retirement is a no-op without another Audit Fact. An authorized Admin can restore it to `ACTIVE` only while it remains free of Rack placements; its map and layout revision are preserved.
- Aisle clearance, doors, columns, irregular Room polygons, and hot/cold aisle semantics are deferred.

### 5.3 Rack capacity and Asset placement

- A Rack has declared u_capacity and one Rack Unit record per U position, numbered from the bottom.
- An Asset may be unassigned or have one active placement.
- `ACTIVE` and `MAINTENANCE` Assets may be placed, moved, or unmapped; moving does not change lifecycle state or Agent binding. Unmapping an Asset with an active Fleet-managed Agent automatically cascade-unlinks that Agent before closing the placement; if no active Agent is linked (`agentId == null`), unmap executes via Fast-Path without gating Fleet. `RETIRED` Assets cannot be placed or have placement changed.
- Assign, move, and unmap are explicit operations recorded through Asset Location. Repeating a move to the current Rack U is a no-op and creates no history interval or Audit Fact.
- One Asset Location references exactly one Rack Unit in v1; each managed Asset occupies 1U.
- An occupied U cannot belong to another active Asset Location.
- Moving or unmapping closes the current Asset Location and preserves its history. Unmapping does not delete or retire the Asset.
- Rack Unit free/occupied state is derived from active Asset Location links. Do not persist a duplicate status unless an approved reservation use case requires it.
- Rack Unit is a storage-level concept; the domain may represent its position as a value object rather than an independently behaving aggregate.

### 5.4 QR identification

- QR can identify either a Rack or a Node/Asset. It is a lookup marker, not the canonical Rack/Asset ID, Agent ID, or AR spatial anchor.
- A Rack or Asset has at most one active QR mapping. QR values are globally unique across active and inactive mapping history and can never be reassigned to another target.
- The system generates opaque QR values for both Nodes and Racks. Node creation and its initial QR mapping are atomic; an authorized Admin assigns or replaces a Rack or Node mapping by requesting a new generated value. Admins do not provide QR values.
- QR changes do not change Rack or Asset identity. Mapping history retains the QR value, target, and active interval. Resolution ignores inactive mappings and reads the target's current data through the existing Asset or Rack query; mapping history does not snapshot target details.
- Label export accepts selected Rack and Asset IDs and produces one printable PDF or SVG document for 1–100 targets. Every target must exist and have an active QR mapping. Rack labels show the canonical Rack ID and confirmed Room/grid cell, or `Unplaced`; Node labels show the Node name and confirmed Rack/U placement, or `Unassigned`. IP is omitted until an authoritative source and data freshness are defined. Physical printing/application is outside Core's business transaction.

### 5.5 Status and lifecycle

- Asset lifecycle states are `ACTIVE`, `MAINTENANCE`, and `RETIRED`. A new Asset starts `ACTIVE` and unassigned. `ACTIVE` describes lifecycle only; it does not imply placement, Agent binding, availability, or healthy operation. Placement is represented by Asset Location, and Agent binding is owned by Agent Management.
- Unmapping an Asset does not change its lifecycle state. Supported transitions are `ACTIVE → MAINTENANCE`, `MAINTENANCE → ACTIVE`, `ACTIVE → RETIRED`, and `RETIRED → ACTIVE`. Retirement requires maintenance to have ended and the Asset to be unmapped; if an active Fleet-managed Agent is linked, Core automatically coordinates a durable Fleet unlink before committing `RETIRED` (legacy non-generation bindings still reject). Restoring an Asset requires it to remain unmapped and unbound; its enrollment gate stays closed until a separately authorized gate operation opens it. The historical record and references are preserved.
- A Maintenance Activity entering `EXECUTE` changes the linked Asset to `MAINTENANCE`. `RESUME` or `ABORT` changes it to `ACTIVE` only when no other Activity is executing for that Asset. A Ticket `OPEN` or `CLOSED` transition alone does not change Asset state.
- IT Admin is the default actor for manual maintenance-state changes. The current assignee may change state only for an Asset linked to their currently assigned Ticket. Authorization is checked at action time. Manual action cannot return an Asset to `ACTIVE` while any Activity is executing for it.
- Rack lifecycle values are `ACTIVE` and `RETIRED`. A Rack can be retired only while it is unplaced from every Room and no Assets remain in its U positions. Restoring a Rack keeps it unplaced and requires it to have no placed Assets.

### 5.6 Permanent purge

- IT Admin can permanently delete a Site, Room, Rack, or Asset through a distinct `/purge` endpoint. Purge is explicit and is not a lifecycle transition; the endpoint does not require prior retirement.
- Purge never cascades topology child records (Sites/Rooms/Racks), **except** that Asset `/purge` automatically cascade-unlinks an active Fleet-managed Agent if one is linked. Site purge requires no Room records; Room purge requires no active Rack placements; Rack purge requires it to be unplaced, contain no placed Assets, and have no active QR mapping; Asset purge requires no active placement, active QR mapping, pending lifecycle operation, or Maintenance state (evaluated before triggering irreversible unlink).
- Audit Facts, QR mapping history, Rack location history, and Asset placement history remain immutable and queryable after the corresponding root record is purged. History queries by canonical ID return an empty list when no retained history exists, rather than 404 solely because the root record is absent.
- Each successful purge and its Audit Fact commit atomically. References that would violate these preconditions cause a conflict and preserve the target record.

### 5.7 Candidate aggregate boundaries

| Aggregate root  | Owns                                                                                                              | Rules protected locally or coordinated by its use case                                                                                                                       |
| --------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Data Center** | Seeded/bootstrap-provisioned facility root, read-only through Flow 1                                              | Default record is available; Flow 1 does not create or update it; child Sites reference it                                                                                   |
| **Site**        | Site identity and Data Center reference                                                                           | Valid parent reference; no separate Building entity                                                                                                                          |
| **Room/Hall**   | Room identity, `ACTIVE`/`RETIRED` status, dimensions, grid configuration, sparse walkway set, and layout revision | Retirement requires no current Rack placements and preserves history; retired Rooms are read-only and excluded from normal lists; valid grid and serialized layout mutations |
| **Rack**        | Rack identity, U capacity, current one-cell Room placement, and lifecycle                                         | U positions fit capacity; retirement requires the Rack to be unplaced and contain no placed Assets                                                                           |
| **Asset**       | Stable Asset identity, name, type/model references, status, and placement history                                 | Type/Model compatibility; at most one active placement; status transition rules                                                                                              |
| **QR Mapping**  | QR value, target type/ID, active/history interval                                                                 | QR value is unique across all history; one active mapping per target                                                                                                         |
| **Purge**       | Physical deletion of one explicitly selected root record                                                         | No cascading; reject while active child/reference constraints exist; retain immutable history and Audit Facts                                                                 |

Treat these as logical boundaries, not a requirement for one collection per aggregate. A placement use case coordinates the Asset and target Rack Unit so two concurrent requests cannot claim the same U. A Room layout use case coordinates the Room and Rack locations to reject invalid or occupied grid cells. Do not combine all Racks into the Room aggregate solely to enforce map geometry.

## 6. Functional requirements

| ID           | Requirement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **AT-FR-01** | Seed/bootstrap provisions the default Data Center. An authorized IT Admin can view it and create/update Site and Room/Hall records beneath it with valid parent references; Flow 1 cannot create or update Data Centers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **AT-FR-02** | A Room records physical width, depth, grid snap, sparse walkway cells, and layout revision. The map grid contains only complete cells: columns = `floor(width_mm / grid_snap_mm)` and rows = `floor(depth_mm / grid_snap_mm)`; remainder strips do not form cells. Empty cells are not stored individually. Walkways cannot overlap Rack locations. Reject grid-snap changes while any Rack or walkway exists; reject width/depth changes if any Rack or walkway cell would fall outside the new grid. Room and map reads return a quoted decimal ETag for `layout_revision` and `Cache-Control: no-store`; layout mutations require the unchanged revision in `If-Match`, and the server increments it and returns the updated revision after successful changes. Cross-Room Rack moves additionally require the source Room ETag in `If-Match-Source`. A stale precondition returns `412 Precondition Failed`. |
| **AT-FR-03** | An authorized IT Admin can create a named Rack under an existing Room with its initial one-cell placement and U capacity; update its name and/or U capacity; move/rotate it through its location operation; and unplace it while retaining the Rack and location history. Layout-changing operations use the Room ETag. Rack read responses include the Rack name and a location label derived from its current coordinates. Rack QR is managed by AT-07.                                                                                                                                                                                                                                                                                                                                                                                                          |
| **AT-FR-04** | A Rack occupies one logical grid cell. Placement is rejected if its integer cell is outside the generated full-cell grid, is occupied, reserved as a walkway, or has an invalid cardinal rotation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **AT-FR-05** | An Asset can be created with a required human-readable name, stable identity, and the seeded Node Asset Type even when its optional, already-existing Model or manufacturer serial number is not known. Flow 1 does not manage Type or Model catalogs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **AT-FR-06** | A new Asset starts `ACTIVE` and unassigned; it may be placed in exactly one available Rack Unit (1U) in v1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **AT-FR-07** | Assign, move, and unmap are explicit operations recorded through Asset Location. Move retains the prior placement record without altering Agent binding; unmap retains the prior placement record without retiring the Asset and automatically cascade-unlinks an active Fleet-managed Agent when present.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **AT-FR-08** | The system generates opaque QR values for new Nodes and for Admin-requested Rack/Node mapping assignments or replacements; supports deactivation and active-only resolution to current target data. QR values remain unique across all history, with at most one active mapping per target. Node creation and its initial mapping are atomic.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **AT-FR-09** | The system can prepare individual or bulk Rack and Node labels in both PDF and SVG formats. Node labels omit IP until an authoritative source and freshness are defined.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **AT-FR-10** | Asset and Rack retirement/restoration enforce the lifecycle and placement preconditions in section 5.5.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **AT-FR-11** | Authorized modules use the Asset & Topology application contract to reference canonical Asset/Rack IDs, query confirmed topology/placement, and request use-case-validated Asset maintenance-state changes. The Asset query returns canonical ID, name, Type ID, lifecycle state, and `currentPlacement: null` when unplaced; its provider is available independently of later Rack and Room-map queries. Contract types expose no domain or persistence types. Placement is not inferred from lifecycle state. Dashboard HTTP/OpenAPI contracts are defined by the corresponding feature tickets.                                                                                                                                                                                                                                                                 |
| **AT-FR-12** | Material changes to topology, Room retirement, Rack layout/location, Asset state, placement, and Rack/Node QR mapping record actor, source, and timestamp through the existing Audit mechanism.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **AT-FR-13** | An authorized IT Admin can retire an empty Room while preserving its identity, Room map, and historical references.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **AT-FR-14** | An authorized IT Admin can permanently purge a Site, Room, Rack, or Asset using a distinct `/purge` endpoint. Topology purge never cascades child topology records and rejects while dependent Rooms, active placements, active QR mapping, pending lifecycle operation, or Maintenance state exist; Asset purge automatically cascade-unlinks an active Fleet-managed Agent after deterministic preconditions pass. Immutable Audit Facts and QR/location histories remain queryable by canonical ID after purge.                                                                                                                                                                                                                                                                                                                                                                            |

## 7. Business rules

1. IT Admin manages Sites, Rooms, Racks, Asset records, placement, QR mappings, and retirement. The default Data Center and Node Asset Type are provisioned through seed/bootstrap and are read-only/reference data in Flow 1. Manual maintenance-state changes follow section 5.5.
2. A child location cannot be created under a missing parent.
3. A Room can be retired only when it has no active Rack placements. Retirement preserves its record and map for history, removes it from the normal Room list, and prevents edits and future Rack placements; direct retrieval continues to report its `RETIRED` status. An authorized Admin can restore it while it remains free of Rack placements. Repeating either transition is a no-op.
4. Asset ID remains stable when hostname, IP, location, QR, or Agent binding changes.
5. One Asset has at most one active location.
6. One Rack Unit has at most one active occupant.
7. A move is atomic from the user's perspective: if destination validation fails, the original location remains active.
8. Unmap releases Rack Units, retains the Asset and history, and cascade-unlinks any active Fleet-managed Agent.
9. Rack retirement and restoration require the Rack to be unplaced in every Room and to contain no placed Assets. Retired Racks are omitted from normal Rack lists, remain directly readable with `RETIRED` status, and cannot be edited, placed, or hold Assets.
10. Asset retirement and its final state follow section 5.5; Agent Management owns binding and no module may query its persistence directly.
11. Health, availability, Agent connectivity, and workload/service state are not Asset state. Maintenance-state coordination follows section 5.5; Monitoring owns alert suppression behavior based on Asset state.
12. Other modules cannot mutate Asset & Topology data through persistence access.
13. Historical placement and marker changes do not overwrite prior topology records. Asset & Topology retains the old/new location or marker values needed to query history. Material-change attribution follows section 10 and uses no separate Audit store.
14. Permanent purge is explicit, non-cascading for topology entities, and separately audited. Enforce each entity's active-reference preconditions from section 5.6 (with automatic Fleet Agent cascade-unlink on Asset purge); keep historical QR and placement/location records queryable after root deletion.

## 8. Main use cases

### 8.1 Create topology and prepare the map

1. Seed/bootstrap provisions the default Data Center; IT Admin retrieves it.
2. IT Admin creates a Site within the default Data Center.
3. IT Admin creates a Room/Hall under the Site with physical dimensions and grid snap, then may mark any valid, unoccupied grid cells as walkways.
4. Core validates positive dimensions and accepted snap configuration.
5. UI renders the rectangular Room and generated grid.

### 8.2 Add and position a Rack

1. IT Admin creates a named Rack in an existing Room with its initial cell, rotation, and U capacity in one operation.
2. UI previews one logical cell at the selected grid coordinate; the backend independently validates the Room, cell bounds, rotation, and occupancy.
3. On success, Core atomically saves the Rack and its initial location. On failure, neither is created.
4. IT Admin may update U capacity. The Rack display location label is derived from its current location and cannot be supplied in a request body.
5. IT Admin may move or rotate the Rack. A request identical to its current Room, cell, and rotation is a no-op; a real move atomically closes the prior location and saves the new location. Invalid moves preserve the current location and history.
6. IT Admin may remove the Rack from its current Room. Core requires the current Room map ETag, atomically closes the active location, advances the Room layout revision, and records the change through Audit. The Rack remains registered, and its location history remains queryable. Repeating the request when the Rack is already unplaced is a no-op without an ETag, revision change, or Audit Fact.

### 8.3 Register and place an Asset

1. IT Admin registers an Asset using the seeded Node Asset Type; an already-existing Model may be supplied or omitted.
2. Core assigns/accepts a stable Asset ID and stores the Asset as unassigned.
3. Admin selects an eligible Rack and one target U position.
4. Core validates Rack eligibility, capacity, and U availability.
5. On success, Core records an active Asset Location.
6. Move and unmap close the active location and retain history.

### 8.4 Retire an Asset or Rack

1. IT Admin requests retirement of an Asset or Rack.
2. Core checks lifecycle transition rules and local placement constraints.
3. Asset retirement is allowed only from `ACTIVE`, after maintenance has ended and the Asset is unmapped. If an active Fleet-managed Agent is linked, Core coordinates durable Agent unlink through Agent Management before committing `RETIRED`; if no Agent is linked, retirement executes via Fast-Path. A Rack can be retired only when no Assets are placed in it.
4. If any precondition fails or Agent binding eligibility cannot be verified, retirement is rejected with the unmet condition.
5. If valid, the lifecycle changes to `RETIRED` and history is retained. A retired Asset or Rack can be restored to `ACTIVE` only after the matching restoration preconditions pass; Asset enrollment remains gated closed.

### 8.5 Manage Rack and Node QR

1. Core generates an opaque QR mapping with a new Node in the same transaction; an IT Admin can request a generated QR mapping for a Rack or Node and replace/deactivate an existing mapping.
2. Core enforces a globally unique QR value across all active and historical mappings and at most one active mapping per target.
3. The mapping change is recorded through the existing Audit mechanism with actor, source, and timestamp; the mapping points to the canonical target ID and retains its active interval.
4. A lookup resolves an active QR to its canonical Rack or Asset ID and returns current target data through the existing Rack or Asset query. Mapping history does not snapshot target data, and inactive historical values do not resolve.
5. Label generation returns the requested single/bulk PDF or SVG output. Node labels include name and current placement; IP is omitted until its authoritative source and freshness are defined.

### 8.6 Permanently purge a topology record

1. IT Admin explicitly calls `DELETE /{resource}/{id}/purge`; soft-retire endpoints remain separate.
2. Core checks the target exists and evaluates its entity-specific active-reference constraints in a transaction.
3. If any dependent Room, active Rack/Asset placement, active QR mapping, pending lifecycle operation, or Maintenance state blocks deletion, Core returns a conflict and leaves the record unchanged. If an active Fleet-managed Agent is linked to an Asset passing all deterministic preconditions, Core coordinates durable Agent unlink before deleting the Asset.
4. Otherwise Core deletes only the selected root and appends its `*.purged` Audit Fact in the same transaction. Historical placement/location and QR records remain queryable by the old canonical ID; no child record is cascaded.

## 9. Module architecture

Implement one NestJS module under src/modules/asset-topology/, following Modular Monolith + Clean Architecture + capability-based vertical slicing.

    src/modules/asset-topology/
    ├── contracts/                 # Only once another module needs a public contract
    ├── domain/                    # Pure TypeScript models, value objects, policies, errors
    ├── application/
    │   ├── asset-registry/
    │   ├── physical-location/
    │   └── physical-identification/
    ├── infrastructure/
    │   └── mongodb/
    ├── presentation/
    │   ├── assets/
    │   ├── topology/
    │   └── physical-identification/
    ├── asset-topology.module.ts
    ├── index.ts                   # Explicit public exports only
    └── README.md

This is a navigation proposal, not mandatory scaffolding. Add a folder only when it improves locality. Co-locate tests with code. Do not create empty contracts, ports, handlers, or generic base repositories.

Cross-domain use cases that require both Asset & Topology and Agent Management contracts are coordinated at the Infrastructure Asset Management Flow application boundary. The coordinator does not own domain data or rules. Binding eligibility requires an `ACTIVE` Node with a current Asset Location; retirement requires a confirmed unbound result from Agent Management and fails closed when binding status is unavailable. This defines interaction ownership without selecting a concurrency mechanism: AT-10 must define and verify protection against concurrent bind/retire operations.

### 9.1 Layer responsibilities

- **Domain:** identity, lifecycle transitions, placement/map value objects, business policies, and domain errors. No NestJS, Mongoose, HTTP, or external SDK dependency.
- **Application:** one use case per primary business outcome; loads required state, invokes policies, coordinates persistence and public module ports.
- **Infrastructure:** MongoDB schemas/stores/mappers and concrete external adapters. It does not decide lifecycle or placement rules.
- **Presentation:** REST input/output validation and controller dispatch. It does not directly mutate persistence or implement business workflows.
- **Contracts:** only stable cross-module queries/commands/events with actual consumers. No internal domain or Mongoose types are exported.

Potential domain roots and persistence mapping must be reviewed before implementation; ERD rows do not automatically map one-to-one to aggregate roots or Mongo collections.

## 10. Cross-module and audit behavior

- Asset & Topology is authoritative for its own IDs, topology, Rack/Node QR mappings, Asset lifecycle, and Asset Location records.
- Agent Management is authoritative for Agent identity and Agent–Node binding. Its public contract supports binding commands and confirmed binding-status queries. The Flow-level application coordinator reads Asset lifecycle and current placement through the Asset & Topology contract before requesting binding; only `ACTIVE`, placed Nodes are eligible. For retirement, the coordinator confirms the Node is unbound through Agent Management before requesting retirement through Asset & Topology, and fails closed if that check is unavailable or unknown. Neither module accesses the other's persistence or directly calls the other.
- Monitoring/Observability owns telemetry and observed health; Asset & Topology supplies stable IDs and confirmed topology.
- Maintenance owns its Activities and requests Asset state changes through an agreed public contract; Ticket Management owns assignment and provides the current-assignee check for manual maintenance authorization.
- Incident, Inspection, and AR clients reference IDs and use public queries/contracts as required.
- Reuse the existing Audit/platform mechanism for actor/source/time/material-change traceability. Do not add a separate audit repository or store.
- The public Asset & Topology application contract exposes canonical IDs and confirmed topology/placement needed by authorized consumers, plus validated commands for requesting Asset maintenance-state changes and serializing Agent enrollment eligibility. It does not expose domain internals or persistence models.
- The Asset query returns `id`, `name`, `assetTypeId`, `lifecycleState`, `agentId` (`string | null`, projecting active Fleet-managed Agents), and `currentPlacement` (`null` or `{ rackId, uPosition }`). The Dashboard uses these fields for Asset inventory/detail and place/move/unmap workflows (Flow 1 use cases 9.1–9.3); `currentPlacement` is the sole placement indicator.
- The Asset query also exposes placement history as ordered Asset Location intervals containing Rack ID, U position, `validFrom`, and `validTo`; unassigned Assets return an empty history list.
- The Rack and Room-map queries are exposed through a dedicated read-only Rack/Room-map port. Rack reads return canonical ID, name, U capacity, and current location (`{ roomId, column, row, rotation }`); when placed, they also return a location label derived from the current `row` and `column`. Rack location history is queryable as ordered, time-bounded intervals. Room-map reads return `id`, Room `status`, `widthMm`, `depthMm`, `gridSnapMm`, full-cell grid dimensions and lower-left origin, layout revision, walkway cells, capacity counts, and confirmed active Rack placements with derived location labels. Retired Room maps remain readable for history, but the server rejects new Rack placements there. The existing Asset query provider remains independently available; the broader consumer port remains unbound until its remaining queries are implemented. These results do not include model/serial metadata, QR mappings, Agent binding, or health.
- Maintenance requests a target Asset state through `requestMaintenanceStateChange`, including the caller actor and source Activity; the Asset & Topology use case validates Asset-owned lifecycle rules. A real state transition and its Audit Fact commit in one transaction. Repeating a request for the state already stored is a successful no-op and creates no additional Audit Fact, so callers can retry after a failed command. Maintenance remains authoritative for Activity state and must confirm no other Activity remains in `EXECUTE` before requesting `ACTIVE`; manual callers must make the same check. Manual callers must also authorize IT Admin or the current assignee of a Ticket linked to the Asset at action time. If the Asset command fails, the Activity transition must remain retryable until both domains agree.
- Ticket Management remains authoritative for assignment and exposes a current-assignee check evaluated at action time. If the check is unavailable, a non-Admin manual maintenance-state change is rejected.
- AT-13 interaction and failure requirements remain tracked in [issue #37](https://github.com/AR-IMMS/core-backend/issues/37); maintenance coordination is tracked by [AT-05 / issue #42](https://github.com/AR-IMMS/core-backend/issues/42). Asset retirement and Agent enrollment coordination are implemented through the public contracts and shared transaction described above; the MongoDB concurrency integration test still requires execution against a configured replica set before the race guarantee is verified in this checkout. Ticket Management and Maintenance ownership agreements remain outside this feature.
- Publish integration events only for a real downstream consumer. Do not introduce a generic event bus or event catalog solely for this module.

## 11. Validation, failure, and concurrency

Expected failures include missing parent location, duplicate active QR, unknown Asset Type/Model, Type–Model mismatch, missing Asset Name, invalid Room dimensions, unsupported snap/rotation, Rack out of bounds, Rack overlap, Rack placement on walkway, duplicate/out-of-grid walkway cells, walkway over an occupied Rack cell, stale layout revision, invalid Room resize/snap change, insufficient Rack capacity, occupied U, invalid status transition, non-empty Rack retirement, and linked-Agent retirement.

Application use cases must preserve prior valid state when a move or update fails. Concurrent placement requests must not allocate the same active Rack Unit or create multiple active locations for one Asset. Enforce this with partial unique MongoDB indexes on active Asset ID and Rack/U, in addition to use-case validation, not only a UI pre-check.

## 12. Security and audit requirements

- Enforce role-based authorization at the API/application boundary: IT Admins manage Flow 1 records, while manual maintenance-state changes are also allowed to the current assignee of a Ticket linked to the Asset, subject to the rules in section 5.5.
- Validate IDs, dimensions, coordinate ranges, snap values, lifecycle inputs, QR values, and model specifications at the boundary and enforce business invariants in domain/application logic.
- Record actor, source, and timestamp for material changes via the existing Audit approach; do not create a separate Audit store.
- Do not log credentials or sensitive Agent information in this module.
- Limit label output to Rack/Node identity and location information required for field use. Omit IP until its authoritative source and freshness are defined.

## 13. Acceptance criteria

The module is ready for its first integration when:

- The seeded default Data Center can be retrieved, and its Site → Room → Rack hierarchy can be created and queried without Flow 1 Data Center create/update operations.
- Room grids contain only complete cells and are generated without persisting individual floor cells. Walkway cells are sparse Room-owned reservations, displayed separately from Racks, and excluded from Rack capacity. Grid-snap changes are rejected while any Rack or walkway exists; width/depth changes are rejected if a Rack or walkway would fall outside the resulting grid.
- A Rack can be created atomically with its initial one-cell location, moved on the Room map, and unplaced while retaining its record and history; invalid bounds, occupied cells, walkway cells, and rotation are rejected by Core. Layout changes require matching Room layout revisions: clients send the last-read revisions unchanged, and Core returns incremented revisions after successful changes, including source and destination revisions for cross-Room Rack moves. Repeating the current Rack location, unplacing an already-unplaced Rack, or sending an identical walkway set is a no-op without history, revision increment, or Audit Fact.
- An empty Room can be retired without deleting its record, map, or historical references. Retired Rooms are omitted from normal Room listings, remain directly readable with `RETIRED` status, cannot be edited or receive Rack placements, and produce one Audit Fact per status transition. An empty retired Room can be restored without changing its map or layout revision.
- An Asset can be registered without a Model, and Type–Model mismatch is rejected when a Model is supplied.
- An Asset can remain unassigned, be placed in one available U, be moved, and be unmapped with location history retained.
- Two concurrent operations cannot commit the same U to different active placements.
- Rack and Node QR generation/assignment, uniqueness, lookup, and label generation work in both PDF and SVG.
- Rack/Asset retirement and restoration preconditions are enforced: Asset retirement requires ACTIVE, maintenance ended, unmapped, and Agent-unlinked; Asset restoration requires RETIRED, unmapped, and Agent-unlinked, and leaves its enrollment gate closed. Rack retirement/restoration requires the Rack to be unplaced and have no placed Assets. Retired Assets/Racks can be restored; their history is retained. Checks use public contracts, not direct cross-module database reads. Concurrent enrollment and retirement serialize through the Asset record within the shared Mongo Unit of Work; the integration test must pass against a replica set to verify the invariant.
- Other modules can consume canonical Asset/Rack IDs and confirmed topology/placement through public contracts without importing internal implementation classes.
- Material changes are attributable by actor, source, and timestamp through the existing Audit mechanism; no separate Audit store exists.
- Focused domain, application, persistence-adapter, and controller tests cover invariants and failure paths.

## 14. Test strategy

- **Domain tests:** identity stability, Type/Model compatibility, approved status transitions, geometry/bounds/overlap, 1U placement/capacity, QR target uniqueness.
- **Application tests:** use-case orchestration, history closure, rejected operations preserving prior state, external eligibility check via a fake public port.
- **Mongo adapter tests:** persistence mapping, active-location uniqueness/concurrency behavior, current/historical placement queries, active QR uniqueness across Rack and Node.
- **API tests:** input validation, authorization, error mapping, and contract response shape.
- Test meaningful business risks; do not mirror every field or method with a trivial test.

## 15. Confirmed v1 constraints and deferred decisions

1. **Room geometry:** v1 supports rectangular Rooms only; irregular boundaries and obstacles are deferred.
2. **Grid configuration:** use per-Room grid_snap_mm; visual major grid lines are UI configuration.
3. **Rack map occupancy:** AT-02 models each Rack as exactly one logical grid cell and does not model physical width/depth. Only complete Room cells exist: `floor(dimension / grid_snap_mm)`; partial remainder strips are not cells.
4. **U occupancy:** v1 places each Asset in one U; occupied/free is derived from active Asset Location; no reservation state.
5. **Asset size:** multi-U, multi-Rack, and fragmented placement are deferred.
6. **QR history:** Rack and Node have QR mappings. Active resolution must be unambiguous; historical QR lookup is not confirmed. Preserve history and attribution.
7. **Asset identity fields:** require `name`; serial number is optional. Asset Tag is deferred unless a distinct inventory lookup use case is approved.
8. **Node label IP:** omit IP from labels until the authoritative source and freshness are defined.
9. **Asset custom attributes:** broad custom attributes are outside the initial Flow 1 implementation unless separately approved.

## 16. Deferred extensions

Add only when a concrete requirement appears: multi-U/multi-Rack/fragmented Asset placement, Row/Aisle entities, hot/cold aisle semantics, Rack clearances and Room obstacles, irregular floor polygons, Asset Component inventory, procurement/ownership assignment, virtual assets, Workload/Service topology, power/cooling/network topology, 3D geometry, or AR spatial anchoring.
