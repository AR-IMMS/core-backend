import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import {
  ASSET_GRAPH_QUERIES_PORT,
  ASSET_TOPOLOGY_BATCH_QUERIES_PORT,
  type AssetGraphQueriesPort,
  type AssetRef,
  type AssetTopologyBatchQueries,
} from '@modules/asset-topology';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  type AuditFactV2,
  type OutboxWriterPort,
  type UnitOfWorkContext,
} from '@platform/events';
import {
  NOTIFICATION_DISPATCH_REQUESTED_EVENT_TYPE,
  NOTIFICATION_DISPATCH_REQUESTED_EVENT_VERSION,
} from '@modules/notifications/contracts';
import {
  PAIRWISE_ADJUDICATOR_PORT,
  type CorrelatableAlertInput,
  type CorrelateAlertResult,
  type IncidentAlertCorrelatorPort,
  type IncidentCommittedEvent,
  type PairwiseAdjudicatorPort,
} from '../contracts/incident-correlator.contract';
import {
  allAlertsResolved,
  deriveUnresolvedTargetKey,
  maxSeverity,
  type IncidentLinkedAlert,
  type IncidentRecord,
} from '../domain/incident';
import { AssetDisplayNameCache } from './asset-display-name.cache';
import { IncidentEventBusService } from './incident-event-bus.service';
import type { IncidentStorePort } from './incident-store.port';
import {
  INCIDENT_CLOCK,
  INCIDENT_ID_GENERATOR,
  INCIDENT_STORE,
} from './incident-store.token';

const DEFAULT_CORRELATION_WINDOW_SECONDS = 300;
const MAX_GRAPH_DISTANCE_HOPS = 2;

function isHeartbeatAbsenceAlert(alert: IncidentLinkedAlert): boolean {
  return (
    alert.signalClass === 'availability' ||
    alert.ruleUid === 'arimms_node_heartbeat_absent'
  );
}

function isNoDataSyntheticResolve(alert: IncidentLinkedAlert): boolean {
  return (
    alert.labels['alertname'] === 'DatasourceNoData' ||
    alert.labels['__datasource_no_data__'] === 'true' ||
    alert.labels['heartbeat_restored'] === 'false'
  );
}

@Injectable()
export class CorrelateAlertUseCase implements IncidentAlertCorrelatorPort {
  private readonly assetNameCache: AssetDisplayNameCache;

  constructor(
    @Inject(INCIDENT_STORE) private readonly store: IncidentStorePort,
    @Inject(ASSET_GRAPH_QUERIES_PORT)
    private readonly assetGraph: AssetGraphQueriesPort,
    @Inject(PAIRWISE_ADJUDICATOR_PORT)
    private readonly adjudicator: PairwiseAdjudicatorPort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    private readonly eventBus: IncidentEventBusService,
    @Optional()
    @Inject(ConfigService)
    private readonly config?: ConfigService,
    @Inject(INCIDENT_CLOCK)
    private readonly now: () => Date = () => new Date(),
    @Inject(INCIDENT_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
    @Optional()
    @Inject(ASSET_TOPOLOGY_BATCH_QUERIES_PORT)
    assetBatchQueries?: AssetTopologyBatchQueries,
  ) {
    this.assetNameCache = new AssetDisplayNameCache(assetBatchQueries, () =>
      this.now().getTime(),
    );
  }

  async correlateAlert(
    alert: CorrelatableAlertInput,
    context: UnitOfWorkContext,
  ): Promise<CorrelateAlertResult> {
    const lockKey =
      alert.correlationScopeKey?.trim() ||
      (alert.assetRef
        ? `ref:${alert.assetRef}`
        : `unresolved:${deriveUnresolvedTargetKey(
            alert.ruleUid,
            alert.labels,
            alert.fingerprint,
          )}`);
    await this.store.acquireCorrelationLock?.(lockKey, context);
    const currentNow = this.now();
    const existingByFp = await this.store.findByAlertFingerprint(
      alert.fingerprint,
      context,
    );
    if (existingByFp) {
      return this.attachToIncident(existingByFp, alert, currentNow, context);
    }

    if (alert.status === 'resolved') {
      return {
        incidentId: null,
        created: false,
        recoveryTriggered: false,
        disposition: 'IGNORED_ORPHAN_RESOLVED',
        pendingEvents: [],
      };
    }

    const windowSeconds =
      this.config?.get<number>('INCIDENT_CORRELATION_WINDOW_SECONDS') ??
      DEFAULT_CORRELATION_WINDOW_SECONDS;
    const cutoff = new Date(currentNow.getTime() - windowSeconds * 1000);
    const activeCandidates = await this.store.findActiveWithinWindow(
      cutoff,
      context,
    );

    if (alert.linkStatus === 'LINKED' && alert.assetRef) {
      const matched = await this.findClosestLinkedIncident(
        alert,
        alert.assetRef as AssetRef,
        activeCandidates,
      );
      if (matched) {
        return this.attachToIncident(matched, alert, currentNow, context);
      }
    } else {
      const targetKey = deriveUnresolvedTargetKey(
        alert.ruleUid,
        alert.labels,
        alert.fingerprint,
      );
      const matchedUnresolved = activeCandidates.find(
        (candidate) =>
          candidate.assetRefs.length === 0 &&
          candidate.targetKeys.includes(targetKey),
      );
      if (matchedUnresolved) {
        return this.attachToIncident(
          matchedUnresolved,
          alert,
          currentNow,
          context,
        );
      }
    }

    return this.createCandidateIncident(alert, currentNow, context);
  }

  publishCommittedEvents(events: readonly IncidentCommittedEvent[]): void {
    for (const ev of events) {
      this.eventBus.publish(ev);
    }
  }

  private async findClosestLinkedIncident(
    alert: CorrelatableAlertInput,
    alertRef: AssetRef,
    candidates: readonly IncidentRecord[],
  ): Promise<IncidentRecord | null> {
    const linkedCandidates = candidates.filter((c) => c.assetRefs.length > 0);
    if (linkedCandidates.length === 0) {
      return null;
    }

    const snapshot = await this.assetGraph.getSnapshot();
    let bestCandidate: IncidentRecord | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (const candidate of linkedCandidates) {
      let minDist = Number.POSITIVE_INFINITY;
      for (const ref of candidate.assetRefs) {
        const dist = await this.assetGraph.computeCausalDistance(
          alertRef,
          ref as AssetRef,
          MAX_GRAPH_DISTANCE_HOPS,
          snapshot,
        );
        if (dist !== null && dist < minDist) {
          minDist = dist;
        }
      }
      if (minDist <= MAX_GRAPH_DISTANCE_HOPS && minDist < bestDistance) {
        bestDistance = minDist;
        bestCandidate = candidate;
      }
    }

    if (bestCandidate) {
      return bestCandidate;
    }

    const decision = await this.adjudicator.adjudicate(
      alert,
      linkedCandidates.map((c) => ({
        incidentId: c.incidentId,
        title: c.title,
        assetRefs: c.assetRefs,
        lastAlertAt: c.lastAlertAt,
      })),
    );
    if (decision.shouldMerge) {
      return linkedCandidates[0];
    }

    return null;
  }

  private async attachToIncident(
    incident: IncidentRecord,
    alert: CorrelatableAlertInput,
    currentNow: Date,
    context: UnitOfWorkContext,
  ): Promise<CorrelateAlertResult> {
    const linkedAlert = toLinkedAlert(alert);
    const updatedAlerts = upsertAlertList(incident.alerts, linkedAlert);
    const updatedRefs =
      alert.linkStatus === 'LINKED' &&
      alert.assetRef &&
      !incident.assetRefs.includes(alert.assetRef)
        ? [...incident.assetRefs, alert.assetRef]
        : incident.assetRefs;

    const targetKey = deriveUnresolvedTargetKey(
      alert.ruleUid,
      alert.labels,
      alert.fingerprint,
    );
    const updatedTargetKeys = incident.targetKeys.includes(targetKey)
      ? incident.targetKeys
      : [...incident.targetKeys, targetKey];

    const newDerivedSeverity = maxSeverity(
      incident.derivedSeverity,
      alert.severity,
    );
    const newSeverity = incident.severityOverridden
      ? incident.severity
      : newDerivedSeverity;

    let nextStatus = incident.status;
    let recoveryObserved = incident.recoveryObserved;
    let recoveryTriggered = false;

    const hasUnconfirmedHeartbeatResolve = updatedAlerts.some(
      (a) => isHeartbeatAbsenceAlert(a) && isNoDataSyntheticResolve(a),
    );
    if (alert.status === 'firing' && incident.status === 'VERIFYING') {
      recoveryObserved = false;
    } else if (
      alert.status === 'resolved' &&
      (incident.status === 'OPEN' ||
        incident.status === 'INVESTIGATING' ||
        incident.status === 'REMEDIATING') &&
      allAlertsResolved(updatedAlerts) &&
      !hasUnconfirmedHeartbeatResolve
    ) {
      nextStatus = 'VERIFYING';
      recoveryObserved = true;
      recoveryTriggered = true;
    }

    const updatedRecord: IncidentRecord = {
      ...incident,
      status: nextStatus,
      severity: newSeverity,
      derivedSeverity: newDerivedSeverity,
      assetRefs: updatedRefs,
      targetKeys: updatedTargetKeys,
      alerts: updatedAlerts,
      recoveryObserved,
      lastAlertAt: currentNow,
      updatedAt: currentNow,
    };

    const saved = await this.store.saveIncident(updatedRecord, context);

    const pendingEvents: IncidentCommittedEvent[] = [];
    if (recoveryTriggered) {
      const recoveryEvent = await this.store.appendEvent(
        {
          eventId: this.generateId(),
          type: 'incident.recovery_observed',
          incidentId: saved.incidentId,
          occurredAt: currentNow,
          payload: {
            previous_status: incident.status,
            status: saved.status,
            recovery_observed: true,
          },
        },
        context,
      );
      const statusEvent = await this.store.appendEvent(
        {
          eventId: this.generateId(),
          type: 'incident.status_changed',
          incidentId: saved.incidentId,
          occurredAt: currentNow,
          payload: {
            previous_status: incident.status,
            status: saved.status,
          },
        },
        context,
      );
      await this.outbox.append(
        this.auditFact(
          saved,
          { type: 'system', id: 'recovery-watcher' },
          'incidents.incident.recovery_observed',
          [
            { field: 'status', before: incident.status, after: saved.status },
            { field: 'recovery_observed', before: false, after: true },
          ],
          currentNow,
        ),
        context,
      );
      pendingEvents.push(recoveryEvent, statusEvent);
    }

    return {
      incidentId: saved.incidentId,
      created: false,
      recoveryTriggered,
      disposition: 'ATTACHED',
      pendingEvents,
    };
  }

  private async createCandidateIncident(
    alert: CorrelatableAlertInput,
    currentNow: Date,
    context: UnitOfWorkContext,
  ): Promise<CorrelateAlertResult> {
    const scope =
      alert.linkStatus === 'LINKED' && alert.assetRef
        ? await this.assetGraph.resolveLocationScope(alert.assetRef as AssetRef)
        : { site_id: null, room_id: null };

    const targetKey = deriveUnresolvedTargetKey(
      alert.ruleUid,
      alert.labels,
      alert.fingerprint,
    );
    const alertName = alert.labels.alertname?.trim() || alert.ruleUid;
    const fallbackLabel =
      alert.labels.host_name ??
      alert.labels.service_name ??
      'unresolved-target';
    const targetLabel = await this.assetNameCache.resolveTitleTarget(
      alert.assetRef,
      fallbackLabel,
    );

    const incident: IncidentRecord = {
      incidentId: `inc-${this.generateId()}`,
      title: `${alertName} on ${targetLabel}`,
      status: 'CANDIDATE',
      severity: alert.severity,
      derivedSeverity: alert.severity,
      severityOverridden: false,
      siteId: scope.site_id,
      roomId: scope.room_id,
      rackId: scope.rack_id ?? null,
      rootAssetRef: alert.assetRef,
      assetRefs: alert.assetRef ? [alert.assetRef] : [],
      targetKeys: [targetKey],
      alerts: [toLinkedAlert(alert)],
      investigations: [],
      investigationRuns: [],
      maintenanceActivityIds: [],
      ticketId: null,
      recoveryObserved: false,
      dismissReason: null,
      resolutionSummary: null,
      closureNote: null,
      openedAt: currentNow,
      lastAlertAt: currentNow,
      updatedAt: currentNow,
      auditSequence: 1,
    };

    const saved = await this.store.saveIncident(incident, context);
    const createdEvent = await this.store.appendEvent(
      {
        eventId: this.generateId(),
        type: 'incident.candidate_created',
        incidentId: saved.incidentId,
        occurredAt: currentNow,
        payload: {
          status: saved.status,
          severity: saved.severity,
          asset_refs: saved.assetRefs,
        },
      },
      context,
    );

    await this.outbox.append(
      this.auditFact(
        saved,
        { type: 'system', id: 'correlator' },
        'incidents.candidate.created',
        [
          { field: 'status', after: saved.status },
          { field: 'severity', after: saved.severity },
          { field: 'asset_refs', after: saved.assetRefs },
        ],
        currentNow,
      ),
      context,
    );

    await this.outbox.append(
      {
        event_id: this.generateId(),
        event_type: NOTIFICATION_DISPATCH_REQUESTED_EVENT_TYPE,
        event_version: NOTIFICATION_DISPATCH_REQUESTED_EVENT_VERSION,
        producer: 'incidents',
        occurred_at: currentNow.toISOString(),
        resource: {
          type: 'incidents.incident',
          id: saved.incidentId,
          sequence: saved.auditSequence,
        },
        payload: {
          event_type: 'incident.opened',
          severity: saved.severity,
          title: saved.title,
          summary: `New incident (${saved.status}) detected on ${targetLabel}.`,
          incident_id: saved.incidentId,
          asset_ref: saved.rootAssetRef ?? saved.assetRefs[0] ?? null,
          site_id: saved.siteId ?? null,
          occurred_at: currentNow.toISOString(),
        },
        context: {},
      },
      context,
    );

    return {
      incidentId: saved.incidentId,
      created: true,
      recoveryTriggered: false,
      disposition: 'CREATED',
      pendingEvents: [createdEvent],
    };
  }

  private auditFact(
    incident: IncidentRecord,
    actor: { readonly type: string; readonly id: string },
    action: string,
    changes: AuditFactV2['payload']['changes'],
    occurredAt: Date,
  ): AuditFactV2 {
    return {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: 'incidents',
      occurred_at: occurredAt.toISOString(),
      resource: {
        type: 'incidents.incident',
        id: incident.incidentId,
        sequence: incident.auditSequence,
      },
      payload: {
        actor: { type: actor.type, id: actor.id },
        action,
        changes,
      },
      context: {},
    };
  }
}

function toLinkedAlert(alert: CorrelatableAlertInput): IncidentLinkedAlert {
  return {
    alertId: alert.alertId,
    fingerprint: alert.fingerprint,
    ruleUid: alert.ruleUid,
    signalClass: alert.signalClass,
    assetRef: alert.assetRef,
    linkStatus: alert.linkStatus,
    severity: alert.severity,
    status: alert.status,
    startsAt: alert.startsAt,
    endsAt: alert.endsAt,
    lastSeenAt: alert.lastSeenAt,
    occurrenceCount: alert.occurrenceCount,
    labels: alert.labels,
  };
}

function upsertAlertList(
  existing: readonly IncidentLinkedAlert[],
  incoming: IncidentLinkedAlert,
): readonly IncidentLinkedAlert[] {
  const index = existing.findIndex(
    (item) => item.fingerprint === incoming.fingerprint,
  );
  if (index === -1) {
    return [...existing, incoming];
  }
  const next = [...existing];
  next[index] = incoming;
  return next;
}
