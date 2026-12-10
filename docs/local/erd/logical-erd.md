# Logical ERD

Attribute types are logical categories. Mermaid relationship lines represent the logical associations supplied in the source ERD.

```mermaid
erDiagram
    IAM_USER {
        Identifier user_id PK
        Text username UK
        Text email UK
        Text display_name "optional"
        Identifier role_code FK
        AccountStatus status "ACTIVE or INACTIVE"
        PresencePreference presence_preference "AUTOMATIC, BUSY, or AWAY"
        CredentialHash password_hash
        Boolean must_change_password
        Timestamp password_changed_at "optional"
        Secret bootstrap_key "optional"
        Integer audit_sequence
        Integer admin_guard_version
        Timestamp created_at
        Timestamp updated_at
    }

    IAM_SESSION {
        Identifier session_id PK
        Identifier user_id FK
        CredentialHash refresh_token_hash
        Timestamp expires_at
        Timestamp revoked_at "optional"
        Timestamp presence_lease_expires_at "optional"
        Timestamp created_at
    }

    IAM_USED_REFRESH_TOKEN {
        Identifier session_id PK, FK
        CredentialHash refresh_token_hash PK
    }

    IAM_ROLE {
        RoleCode role_code PK "IT_ADMIN, OPERATOR, or TECHNICIAN"
        Text description
    }

    IAM_PERMISSION {
        PermissionCode permission_code PK
        Text description
    }

    IAM_ROLE_PERMISSION {
        RoleCode role_code PK, FK
        PermissionCode permission_code PK, FK
    }

    IAM_USER_PERMISSION {
        Identifier user_id PK, FK
        PermissionCode permission_code PK, FK
    }

    AGENT_INSTALLATION {
        Identifier installation_id PK
        Identifier enrollment_id
        Text agent_version
        Environment environment
        Metadata metadata "optional enrollment metadata"
        Timestamp created_at
        Timestamp updated_at "optional"
    }

    AGENT_BINDING {
        Identifier binding_id PK
        Identifier installation_id FK
        Identifier node_id "external Asset & Topology reference"
        BindingStatus status "active or revoked"
        Timestamp created_at
        Timestamp revoked_at "optional"
        Identifier revoked_by "optional actor reference"
    }

    AGENT_CREDENTIAL {
        Identifier credential_id PK
        Identifier binding_id FK
        CredentialHash credential_hash UK
        CredentialStatus status "active or revoked"
        Timestamp created_at
        Timestamp revoked_at "optional"
    }

    AGENT_BOOTSTRAP_TOKEN {
        Identifier token_id PK
        Identifier node_id "external Asset & Topology reference"
        CredentialHash token_hash UK
        Identifier created_by "actor reference"
        BootstrapTokenStatus status "active, consumed, or invalidated"
        Timestamp expires_at
        Timestamp created_at
        Timestamp consumed_at "optional"
        Timestamp invalidated_at "optional"
    }

    AGENT_ENROLLMENT_ATTEMPT {
        Identifier attempt_id PK
        Text request_fingerprint
        Text status "committed"
        Identifier installation_id FK
        Identifier binding_id FK
        Identifier credential_id FK
        Timestamp committed_at
    }

    AGENT_ENROLLMENT_RECOVERY {
        Identifier attempt_id PK, FK
        Text request_fingerprint
        EncryptedEnrollmentResult encrypted_result
        Timestamp committed_at
        Timestamp expires_at
    }

    AUDIT_RECORD {
        Identifier event_id PK "unique idempotency key"
        EventType event_type
        PositiveInteger event_version
        ProducerId producer
        ActionCode action
        Timestamp occurred_at
        RequestId request_id "optional correlation context"
        TraceId trace_id "optional correlation context"
        Timestamp created_at
    }

    AUDIT_ACTOR_REFERENCE {
        Identifier event_id PK, FK
        ActorType actor_type
        Identifier actor_id
    }

    AUDIT_RESOURCE_REFERENCE {
        Identifier event_id PK, FK
        ResourceType resource_type
        Identifier resource_id
    }

    AUDIT_CHANGE {
        Identifier event_id PK, FK
        FieldName field_name PK
        ChangeValue before_value "optional scalar or flat string list"
        ChangeValue after_value "optional scalar or flat string list"
    }

    ASSET_TYPE {
        Identifier asset_type_id PK
        Text name
    }

    ASSET_MODEL {
        Identifier asset_model_id PK
        Identifier asset_type_id FK
        Text name
    }

    ASSET {
        Identifier asset_id PK
        Text name
        Identifier asset_type_id FK
        Identifier asset_model_id FK "optional"
        Text serial_number "optional"
        AssetLifecycleState lifecycle_state "ACTIVE, MAINTENANCE, or RETIRED"
        Identifier agent_id "optional, Fleet-managed projection"
        Identifier agent_binding_generation "optional, compare-generation guard"
        Integer agent_binding_revision
        Integer audit_sequence
        Timestamp created_at
        Timestamp updated_at
    }

    DATA_CENTER {
        Identifier data_center_id PK
        Text name
        Timestamp created_at
        Timestamp updated_at
    }

    SITE {
        Identifier site_id PK
        Identifier data_center_id FK
        Text name
        Integer audit_sequence
        Timestamp created_at
        Timestamp updated_at
    }

    ROOM {
        Identifier room_id PK
        Identifier site_id FK
        Text name
        PositiveInteger width_mm
        PositiveInteger depth_mm
        PositiveInteger grid_snap_mm
        Integer layout_revision
        RoomStatus status "ACTIVE or RETIRED"
        Integer audit_sequence
        Timestamp created_at
        Timestamp updated_at
    }

    ROOM_WALKWAY_CELL {
        Identifier room_id PK, FK
        Integer column PK
        Integer row PK
    }

    RACK {
        Identifier rack_id PK
        Text name
        PositiveInteger u_capacity
        Integer audit_sequence
        Timestamp created_at
        Timestamp updated_at
    }

    RACK_UNIT {
        Identifier rack_id PK, FK
        PositiveInteger u_position PK
    }

    RACK_LOCATION {
        Identifier rack_location_id PK
        Identifier rack_id FK
        Identifier room_id FK
        Integer column
        Integer row
        Rotation rotation "0, 90, 180, or 270 degrees"
        Timestamp valid_from
        Timestamp valid_to "optional; absent means current"
    }

    ASSET_LOCATION {
        Identifier asset_location_id PK
        Identifier asset_id FK
        Identifier rack_id FK
        PositiveInteger u_position FK
        Timestamp valid_from
        Timestamp valid_to "optional; absent means current"
    }

    QR_MAPPING {
        Identifier qr_mapping_id PK
        Text value UK
        QRTargetType target_type "asset or rack"
        Identifier target_id "polymorphic reference to Asset or Rack"
        Timestamp valid_from
        Timestamp valid_to "optional"
        Boolean active
    }


    TICKET_BUSINESS_CONTEXT {
        Identifier ticket_id PK "Core-owned stable identifier"
        Identifier zammad_ticket_id UK "optional external reference"
        BusinessDomain primary_domain "ASSET or INCIDENT"
        Identifier primary_subject_id "cross-context reference"
        Identifier business_owner_user_id "IAM User reference"
        Identifier created_by "IAM User reference"
        IntegrationState integration_state "PENDING, LINKED, RECONCILIATION_REQUIRED"
        Timestamp created_at
        Timestamp updated_at
    }

    subgraph ZAMMAD["Zammad - External System"]
        ZAMMAD_TICKET {
            Identifier zammad_ticket_id PK
            Text title
            Text description
            TicketState state
            TicketPriority priority
            Identifier owner_id "Zammad assignee"
            Identifier group_id "Zammad group"
            Identifier customer_id "Zammad customer"
            Timestamp created_at
            Timestamp updated_at
        }

        ZAMMAD_TICKET_ARTICLE {
            Identifier zammad_article_id PK
            Identifier zammad_ticket_id FK
            Text body
            ArticleType type
            Identifier created_by
            Timestamp created_at
        }

        ZAMMAD_TICKET ||--o{ ZAMMAD_TICKET_ARTICLE : contains
    end


    MONITORED_RESOURCE {
        Identifier resource_id PK
        ResourceType resource_type
        Text display_name
        Identifier asset_id "optional external Asset reference"
        ResourceIdentity identity "canonical identity and source claims"
        ResourceStatus status "ACTIVE or RETIRED"
        Timestamp discovered_at
        Timestamp created_at
        Timestamp updated_at
    }

    RESOURCE_RELATION {
        Identifier relation_id PK
        Identifier source_resource_id FK
        Identifier target_resource_id FK
        RelationType relation_type
        RelationOrigin origin "DECLARED or DISCOVERED"
        Timestamp created_at
        Timestamp updated_at
    }


    INCIDENT {
        Identifier incident_id PK
        Text title
        Text description "optional"
        IncidentStatus status
        IncidentSeverity severity
        IncidentCategory category
        Identifier suspected_resource_id "optional Monitoring reference"
        Identifier declared_by "optional IAM User reference"
        Identifier resolved_by "optional IAM User reference"
        Text resolution_summary "optional"
        Timestamp detected_at
        Timestamp opened_at "optional"
        Timestamp resolved_at "optional"
        Timestamp closed_at "optional"
        Timestamp created_at
        Timestamp updated_at
    }

    ALERT_OBSERVATION {
        Identifier observation_id PK
        Text idempotency_key UK
        Identifier grafana_rule_id "external reference"
        Text alert_fingerprint
        AlertStatus alert_status "FIRING or RESOLVED"
        Identifier resource_id "optional Monitoring reference"
        ResourceResolutionStatus resolution_status
        AlertLabels labels "snapshot"
        Timestamp starts_at
        Timestamp ends_at "optional"
        Timestamp received_at
        ObservationSource source "WEBHOOK or RECONCILIATION"
    }

    INCIDENT_ALERT_LINK {
        Identifier link_id PK
        Identifier incident_id FK
        Identifier observation_id FK
        CorrelationType correlation_type
        Text correlation_reason "optional"
        Identifier linked_by "optional IAM actor reference"
        Timestamp linked_at
        Timestamp unlinked_at "optional"
    }

    INCIDENT_EVIDENCE {
        Identifier evidence_id PK
        Identifier incident_id FK
        EvidenceType evidence_type
        EvidenceSource source
        Identifier resource_id "optional Monitoring reference"
        EvidenceReference reference "query, trace, log, or record reference"
        EvidenceSnapshot snapshot "optional"
        Text summary "optional"
        Timestamp observed_from "optional"
        Timestamp observed_to "optional"
        Timestamp created_at
    }

    IMPACT_ASSESSMENT {
        Identifier assessment_id PK
        Identifier incident_id FK
        AssessmentStatus status
        Timestamp window_from
        Timestamp window_to
        Text summary "optional"
        CoverageSummary coverage "telemetry and trace coverage"
        Identifier requested_by "optional IAM User reference"
        Timestamp created_at
    }

    AFFECTED_RESOURCE_ENTRY {
        Identifier entry_id PK
        Identifier assessment_id FK
        Identifier resource_id "Monitoring reference"
        ImpactLevel impact_level "POTENTIAL, OBSERVED, CONFIRMED"
        ImpactRole impact_role "SOURCE_CANDIDATE, DIRECT, INDIRECT"
        EvidenceAvailability evidence_status
        Text rationale "optional"
        Identifier confirmed_by "optional IAM User reference"
        Timestamp confirmed_at "optional"
    }

    INCIDENT ||--o{ ALERT_OBSERVATION : "is associated through links"
    INCIDENT ||--o{ INCIDENT_ALERT_LINK : "has links"
    ALERT_OBSERVATION ||--o{ INCIDENT_ALERT_LINK : "supports links"

    INCIDENT ||--o{ INCIDENT_EVIDENCE : "has evidence"
    INCIDENT ||--o{ IMPACT_ASSESSMENT : "has assessments"
    IMPACT_ASSESSMENT ||--o{ AFFECTED_RESOURCE_ENTRY : "identifies"

    MONITORED_RESOURCE |o--o{ ALERT_OBSERVATION : "is observed in"
    MONITORED_RESOURCE |o--o{ INCIDENT_EVIDENCE : "is referenced by"
    MONITORED_RESOURCE ||--o{ AFFECTED_RESOURCE_ENTRY : "is assessed in"

    MONITORED_RESOURCE ||--o{ RESOURCE_RELATION : "source of"
    MONITORED_RESOURCE ||--o{ RESOURCE_RELATION : "target of"

    ASSET |o--o{ MONITORED_RESOURCE : "may represent"

    TICKET_BUSINESS_CONTEXT ||--o| ZAMMAD_TICKET : maps_to

    IAM_USER ||--o{ TICKET_BUSINESS_CONTEXT : owns_business_outcome
    IAM_USER |o--o{ ZAMMAD_TICKET : is_assigned_to

    ASSET |o--o{ TICKET_BUSINESS_CONTEXT : may_be_primary_subject
    INCIDENT |o--o{ TICKET_BUSINESS_CONTEXT : may_be_primary_subject

    IAM_ROLE ||--o{ IAM_USER : assigned_to
    IAM_USER ||--o{ IAM_SESSION : authenticates_with
    IAM_SESSION ||--o{ IAM_USED_REFRESH_TOKEN : records_reuse_protection
    IAM_ROLE ||--o{ IAM_ROLE_PERMISSION : has_baseline
    IAM_PERMISSION ||--o{ IAM_ROLE_PERMISSION : included_in_roles
    IAM_USER ||--o{ IAM_USER_PERMISSION : receives_additional_grants
    IAM_PERMISSION ||--o{ IAM_USER_PERMISSION : granted_to_users

    AGENT_INSTALLATION ||--o{ AGENT_BINDING : has_binding_history
    AGENT_BINDING ||--o{ AGENT_CREDENTIAL : has_credentials
    AGENT_INSTALLATION ||--o{ AGENT_ENROLLMENT_ATTEMPT : enrolled_by_attempt
    AGENT_BINDING ||--o{ AGENT_ENROLLMENT_ATTEMPT : created_by_attempt
    AGENT_CREDENTIAL ||--o{ AGENT_ENROLLMENT_ATTEMPT : issued_by_attempt
    AGENT_ENROLLMENT_ATTEMPT ||--o| AGENT_ENROLLMENT_RECOVERY : may_have_recovery_escrow

    %% BUSINESS_FACT ||--o{ OUTBOX_DELIVERY : tracks_delivery_to
    %% BUSINESS_FACT ||--o| AUDIT_RECORD : may_be_projected_as
    AUDIT_RECORD ||--|| AUDIT_ACTOR_REFERENCE : records_actor_reference
    AUDIT_RECORD ||--|| AUDIT_RESOURCE_REFERENCE : records_resource_reference
    AUDIT_RECORD ||--o{ AUDIT_CHANGE : records_field_changes

    ASSET ||--o{ AGENT_BINDING : "has binding history"
    ASSET ||--o{ AGENT_BOOTSTRAP_TOKEN : "receives bootstrap tokens"

    AGENT_INSTALLATION ||--o{ AGENT_BINDING : "has binding history"
    ASSET_TYPE ||--o{ ASSET_MODEL : defines_models
    ASSET_TYPE ||--o{ ASSET : classifies
    ASSET_MODEL o|--o{ ASSET : optionally_identifies_model
    DATA_CENTER ||--o{ SITE : contains
    SITE ||--o{ ROOM : contains
    ROOM ||--o{ ROOM_WALKWAY_CELL : reserves_cells
    RACK ||--o{ RACK_UNIT : has_capacity_slots
    RACK ||--o{ RACK_LOCATION : has_location_history
    ROOM ||--o{ RACK_LOCATION : contains_over_time
    ASSET ||--o{ ASSET_LOCATION : has_placement_history
    RACK_UNIT ||--o{ ASSET_LOCATION : occupied_over_time
    ASSET ||--o{ QR_MAPPING : may_be_identified_by
    RACK ||--o{ QR_MAPPING : may_be_identified_by
```

## Asset lifecycle, placement, and Agent binding

These are three separate state dimensions. Creating or unmapping an Asset does not itself create or remove an Agent binding. Agent enrollment requires an active, placed Node; a later unmap preserves an existing binding. The `RETIRED` state and its retirement preconditions are described by the Asset & Topology specification, but the current Asset domain has no retirement command, so the retirement transition is marked as specified, not implemented.

### Asset lifecycle

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: Create Asset
    ACTIVE --> MAINTENANCE: Maintenance starts
    MAINTENANCE --> ACTIVE: Maintenance ends
    ACTIVE -.-> RETIRED: Specified: retire when unplaced and unbound
    RETIRED --> [*]
```

The lifecycle transition from `ACTIVE` to `RETIRED` is a specification target, not an implemented operation. `RETIRED` is terminal. Maintenance changes the Asset lifecycle state; placement changes do not.

### Rack placement

```mermaid
stateDiagram-v2
    [*] --> UNASSIGNED: Asset created
    UNASSIGNED --> PLACED: Place in available Rack U
    PLACED --> PLACED: Move to another Rack U
    PLACED --> UNASSIGNED: Unmap from Rack
```

`ACTIVE` and `MAINTENANCE` Assets may be placed, moved, and unmapped. `RETIRED` Assets cannot have placement changed. Each placement is a time-bounded Asset Location record; move and unmap close the current record and retain history. Unmapping leaves lifecycle and Agent binding unchanged.

### Agent binding to Node

```mermaid
stateDiagram-v2
    [*] --> UNBOUND
    UNBOUND --> UNBOUND: Issue bootstrap token when Node is active and placed
    UNBOUND --> BOUND: Enroll Agent with valid token
    BOUND --> UNBOUND: Revoke binding and credentials
```

The bootstrap-token step does not bind an Agent. Enrollment creates the binding and credential. Agent Management owns both and checks Node eligibility through its public Asset & Topology contract. Unmapping a bound Node does not revoke its binding; binding revocation is a separate operation owned by Agent Management.
