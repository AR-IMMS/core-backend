import type { UnitOfWorkContext } from '@platform/events';
import type { AssetRef, LinkStatus } from '@modules/asset-topology';
import type {
  AlertListSort,
  AlertSource,
  AlertStatus,
  AlertSuppressionState,
  IncidentSeverity,
  NormalizedAlertRecord,
  SignalClass,
} from '../domain/normalized-alert';

export interface AlertIngestSummary {
  readonly received: number;
  readonly deduplicated: number;
  readonly linked: number;
  readonly unresolved: number;
  readonly suppressed: number;
  readonly ignored: number;
  readonly affected_incident_ids: readonly string[];
}

export interface UpsertAlertInput {
  readonly alertId: string;
  readonly source?: AlertSource;
  readonly fingerprint: string;
  readonly ruleUid: string;
  readonly signalClass: SignalClass;
  readonly assetRef: AssetRef | null;
  readonly linkStatus: LinkStatus;
  readonly suppressed?: boolean;
  readonly suppressionReason?: string | null;
  readonly maintenanceWindowId?: string | null;
  readonly incidentId: string | null;
  readonly suppressionState: AlertSuppressionState;
  readonly suppressedByWindowId: string | null;
  readonly siteId: string | null;
  readonly roomId: string | null;
  readonly rackId: string | null;
  readonly severity: IncidentSeverity;
  readonly status: AlertStatus;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  readonly lastSeenAt: Date;
  readonly labels: Readonly<Record<string, string>>;
}

export interface UpsertAlertResult {
  readonly alert: NormalizedAlertRecord;
  readonly deduplicated: boolean;
}

export interface AlertListCursor {
  readonly sort: AlertListSort;
  readonly alertId: string;
  readonly timestamp?: Date;
  readonly severityRank?: number;
}

export interface ListAlertsFilter {
  readonly afterAlertId?: string;
  readonly cursor?: AlertListCursor;
  readonly pageSize: number;
  readonly incidentId?: string;
  readonly status?: AlertStatus;
  readonly linkStatus?: LinkStatus;
  readonly signalClass?: SignalClass;
  readonly assetRef?: string;
  readonly suppressionState?: AlertSuppressionState;
  readonly suppressed?: boolean;
  readonly siteId?: string;
  readonly roomId?: string;
  readonly rackId?: string;
  readonly from?: Date;
  readonly to?: Date;
  readonly search?: string;
  readonly sort?: AlertListSort;
}

export interface ListAlertsPage {
  readonly alerts: readonly NormalizedAlertRecord[];
  readonly nextCursorAlertId: string | null;
  readonly nextCursor?: AlertListCursor | null;
}

export interface WebhookIdempotencyRecord {
  readonly key: string;
  readonly payloadHash: string;
  readonly result: AlertIngestSummary;
}

export interface UpdateAlertSuppressionInput {
  readonly alertId: string;
  readonly suppressionState: AlertSuppressionState;
  readonly suppressedByWindowId: string | null;
}

export interface MonitoringAlertStorePort {
  upsertAlert(
    input: UpsertAlertInput,
    context: UnitOfWorkContext,
  ): Promise<UpsertAlertResult>;
  resolveSuppressedAlert(
    input: UpsertAlertInput,
    context: UnitOfWorkContext,
  ): Promise<NormalizedAlertRecord | null>;
  attachIncidentId(
    alertId: string,
    incidentId: string,
    context: UnitOfWorkContext,
  ): Promise<void>;
  listFiringAlertsByWindow(
    windowId: string,
    context?: UnitOfWorkContext,
  ): Promise<readonly NormalizedAlertRecord[]>;
  updateAlertSuppression(
    input: UpdateAlertSuppressionInput,
    context: UnitOfWorkContext,
  ): Promise<NormalizedAlertRecord>;
  listAlerts(filter: ListAlertsFilter): Promise<ListAlertsPage>;
  findWebhookIdempotency(
    key: string,
    context?: UnitOfWorkContext,
  ): Promise<WebhookIdempotencyRecord | null>;
  saveWebhookIdempotency(
    record: WebhookIdempotencyRecord,
    context: UnitOfWorkContext,
  ): Promise<void>;
}
