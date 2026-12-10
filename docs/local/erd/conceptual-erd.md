# CONCEPTUAL ERD

```mermaid
%%{init: { "er": { "layout": "elk" } }}%%

erDiagram
    direction TB

    %% SYSTEM: AR-IMMS

    subgraph IAM["IAM Context"]
        IAM_ROLE ||--o{ IAM_USER : "is assigned to"
        IAM_ROLE }o--o{ IAM_PERMISSION : "provides baseline capabilities"
        IAM_USER }o--o{ IAM_PERMISSION : "may receive additional grants"
        IAM_USER ||--o{ IAM_SESSION : "authenticates through"
        IAM_USER ||--|| USER_PRESENCE : "has a derived presence"
        IAM_SESSION }o..o| USER_PRESENCE : "contributes a live lease to"
    end

    subgraph ASSET_TOPOLOGY["Asset & Topology Context"]
        ASSET_TYPE ||--o{ ASSET : "classifies"
        ASSET_MODEL o|--o{ ASSET : "describes"
        ASSET ||--o{ ASSET_PLACEMENT : "has placement history"
        RACK ||--o{ ASSET_PLACEMENT : "hosts over time"
        ASSET ||--o{ QR_MAPPING : "may be identified by"
        RACK ||--o{ QR_MAPPING : "may be identified by"

        DATA_CENTER ||--o{ SITE : "contains"
        SITE ||--o{ ROOM : "contains"
        ROOM ||--|| ROOM_MAP : "has a layout"
        ROOM ||--o{ RACK_LOCATION : "contains racks over time"
        RACK ||--o{ RACK_LOCATION : "has location history"
    end

    subgraph AUDIT["Audit Context"]
        AUDIT_RECORD ||--|| AUDIT_ACTOR_REFERENCE : "records actor reference"
        AUDIT_RECORD ||--|| AUDIT_RESOURCE_REFERENCE : "records resource reference"
        AUDIT_RECORD ||--o{ AUDIT_CHANGE : "records changes"
    end

    subgraph AGENT_MANAGEMENT["Agent Management Context"]
        ENROLLMENT_TOKEN ||--o| AGENT_REGISTRATION : "authorizes"
        AGENT ||--o{ AGENT_REGISTRATION : "registers through"
        AGENT ||--o{ AGENT_BINDING : "has binding history"
    end

    subgraph MONITORING["Monitoring Context"]
        MONITORED_RESOURCE ||--o{ RESOURCE_RELATION : "is source of"
        MONITORED_RESOURCE ||--o{ RESOURCE_RELATION : "is target of"
    end

    subgraph GRAFANA["Grafana Alerting - External System"]
        ALERT_RULE ||--o{ ALERT_INSTANCE : "generates"
    end

    subgraph INCIDENT_MANAGEMENT["Incident Management Context"]
        INCIDENT ||--o{ INCIDENT_EVIDENCE : "is supported by"
        INCIDENT ||--o{ IMPACT_ASSESSMENT : "has assessments"
        IMPACT_ASSESSMENT ||--o{ AFFECTED_RESOURCE_ENTRY : "identifies"
        INCIDENT ||--o{ AI_INVESTIGATION : "is investigated through"
    end

    subgraph TICKET_MANAGEMENT["Ticket Management Context"]
        TICKET_BUSINESS_CONTEXT
    end

    subgraph ZAMMAD["Zammad - External System"]
        TICKET ||--o{ TICKET_ARTICLE : "contains"
    end

    subgraph MAINTENANCE["Maintenance Management Context"]
        RUNBOOK ||--o{ MAINTENANCE_ACTIVITY : "guides"
        MAINTENANCE_ACTIVITY ||--o{ INSPECTION : "includes"
        MAINTENANCE_ACTIVITY ||--o| MAINTENANCE_RECORD : "produces"
        RUNBOOK }o--o{ MAINTENANCE_DOCUMENT : "references"
    end

    NOTIFICATION_CHANNEL ||--o{ NOTIFICATION : "may deliver"

    %% CROSS-CONTEXT: AGENT & ASSET
    ASSET ||--o{ AGENT_BINDING : "is associated with"

    %% CROSS-CONTEXT: MONITORING
    ASSET |o--o{ MONITORED_RESOURCE : "represents"
    AGENT }o--o{ MONITORED_RESOURCE : "observes"

    %% CROSS-CONTEXT: GRAFANA ALERTING
    MONITORED_RESOURCE |o--o{ ALERT_INSTANCE : "is observed by"
    ALERT_INSTANCE }o--o{ INCIDENT : "contributes to"

    %% CROSS-CONTEXT: INCIDENT & IMPACT
    MONITORED_RESOURCE ||--o{ AFFECTED_RESOURCE_ENTRY : "is assessed in"

    %% CROSS-CONTEXT: INCIDENT & TICKET
    INCIDENT ||--o{ TICKET_BUSINESS_CONTEXT : "may be primary subject of"
    TICKET ||--|| TICKET_BUSINESS_CONTEXT : "has business context"

    %% CROSS-CONTEXT: IAM & TICKET
    IAM_USER ||--o{ TICKET_BUSINESS_CONTEXT : "owns business outcome"
    IAM_USER |o--o{ TICKET : "is assigned to"

    %% CROSS-CONTEXT: MAINTENANCE
    TICKET ||--o{ MAINTENANCE_ACTIVITY : "coordinates"
    ASSET ||--o{ MAINTENANCE_ACTIVITY : "is maintained through"
    IAM_USER ||--o{ MAINTENANCE_ACTIVITY : "performs"
    ASSET ||--o{ INSPECTION : "is inspected through"
    IAM_USER ||--o{ INSPECTION : "conducts"
    ASSET |o--o{ MAINTENANCE_DOCUMENT : "has documentation"
    %% (Đã lược bỏ dòng trùng lặp "ASSET ||--o{ MAINTENANCE_ACTIVITY : "is maintained through"")

    %% CROSS-CONTEXT: NOTIFICATION
    IAM_USER |o--o{ NOTIFICATION_CHANNEL : "receives"

    %% CROSS-CONTEXT: AI INVESTIGATION
    AI_INVESTIGATION }o--o{ INCIDENT_EVIDENCE : "references"
    AI_INVESTIGATION }o--o{ RUNBOOK : "recommends"
    AI_INVESTIGATION }o--o{ MAINTENANCE_DOCUMENT : "references"

    IAM_USER |o--o{ AI_INVESTIGATION : "requests"
```
