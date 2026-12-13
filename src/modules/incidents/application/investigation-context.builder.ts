import { Inject, Injectable } from '@nestjs/common';
import {
  ASSET_GRAPH_QUERIES_PORT,
  type AssetGraphNode,
  type AssetGraphQueriesPort,
  type AssetRef,
} from '@modules/asset-topology';
import { IncidentNotFoundError } from '../domain/incident.errors';
import { INCIDENT_STORE } from './incident-store.token';
import type { IncidentStorePort } from './incident-store.port';
import type {
  InvestigationContextAsset,
  InvestigationContextEdge,
  InvestigationContextPayload,
  InvestigationTelemetryHints,
} from './investigation-dispatch.port';

const MAX_SUBGRAPH_ASSETS = 50;
const WINDOW_PRE_ALERT_MS = 15 * 60 * 1000;

const EDGE_PRIORITY: Readonly<Record<string, number>> = {
  runs_on: 0,
  powered_by: 1,
  cooled_by: 2,
  contains: 3,
  depends_on: 4,
};

@Injectable()
export class InvestigationContextBuilder {
  constructor(
    @Inject(INCIDENT_STORE) private readonly store: IncidentStorePort,
    @Inject(ASSET_GRAPH_QUERIES_PORT)
    private readonly assetGraph: AssetGraphQueriesPort,
  ) {}

  async build(
    incidentId: string,
    investigationId: string,
    now: Date = new Date(),
  ): Promise<InvestigationContextPayload> {
    const incident = await this.store.findById(incidentId);
    if (!incident) {
      throw new IncidentNotFoundError(incidentId);
    }

    const snapshot = await this.assetGraph.getSnapshot();
    const nodeByRef = new Map<string, AssetGraphNode>(
      snapshot.nodes.map((node) => [node.ref, node]),
    );

    const seeds: string[] = [];
    if (incident.rootAssetRef) {
      seeds.push(incident.rootAssetRef);
    }
    for (const ref of incident.assetRefs) {
      if (!seeds.includes(ref)) {
        seeds.push(ref);
      }
    }

    const blast =
      seeds[0] !== undefined
        ? await this.assetGraph.computeBlastRadius(seeds[0] as AssetRef, 2)
        : null;
    const blastRefs = blast ? blast.impacted.map((i) => i.asset_ref) : [];

    // Depth-2 BFS over Asset Graph bounded cleanly to MAX_SUBGRAPH_ASSETS (50)
    const selected = new Set<string>();
    const queue: Array<{ ref: string; depth: number }> = [];
    for (const seed of seeds) {
      if (nodeByRef.has(seed) && selected.size < MAX_SUBGRAPH_ASSETS) {
        selected.add(seed);
        queue.push({ ref: seed, depth: 0 });
      }
    }

    const prioritizedEdges = [...snapshot.edges].sort(
      (a, b) => (EDGE_PRIORITY[a.kind] ?? 9) - (EDGE_PRIORITY[b.kind] ?? 9),
    );

    while (queue.length > 0 && selected.size < MAX_SUBGRAPH_ASSETS) {
      const current = queue.shift()!;
      if (current.depth >= 2) {
        continue;
      }
      for (const edge of prioritizedEdges) {
        let neighbor: string | null = null;
        if (edge.src_ref === current.ref) {
          neighbor = edge.dst_ref;
        } else if (edge.dst_ref === current.ref) {
          neighbor = edge.src_ref;
        }
        if (
          neighbor &&
          nodeByRef.has(neighbor) &&
          !selected.has(neighbor) &&
          selected.size < MAX_SUBGRAPH_ASSETS
        ) {
          selected.add(neighbor);
          queue.push({ ref: neighbor, depth: current.depth + 1 });
        }
      }
    }

    const assets: InvestigationContextAsset[] = [...selected]
      .sort()
      .map((ref) => toContextAsset(nodeByRef.get(ref)!));

    const edges: InvestigationContextEdge[] = snapshot.edges
      .filter(
        (edge) => selected.has(edge.src_ref) && selected.has(edge.dst_ref),
      )
      .map((edge) => ({
        edge_id: edge.id,
        src_asset_ref: edge.src_ref,
        dst_asset_ref: edge.dst_ref,
        kind: edge.kind,
      }));

    const startTimestamps = incident.alerts.map((a) => a.startsAt.getTime());
    const anchorMs =
      startTimestamps.length > 0
        ? Math.min(...startTimestamps)
        : incident.openedAt.getTime();
    const windowStart = new Date(anchorMs - WINDOW_PRE_ALERT_MS);

    return {
      investigation_id: investigationId,
      incident_id: incident.incidentId,
      title: incident.title,
      severity: incident.severity,
      status: incident.status,
      root_asset_ref: incident.rootAssetRef,
      asset_refs: [...incident.assetRefs],
      blast_radius_asset_refs: blastRefs,
      graph_version: snapshot.graph_version,
      assets,
      edges,
      alerts: incident.alerts.map((alert) => ({
        alert_id: alert.alertId,
        fingerprint: alert.fingerprint,
        rule_uid: alert.ruleUid,
        signal_class: alert.signalClass,
        asset_ref: alert.assetRef,
        link_status: alert.linkStatus,
        severity: alert.severity,
        status: alert.status,
        starts_at: alert.startsAt.toISOString(),
        last_seen_at: alert.lastSeenAt.toISOString(),
        labels: alert.labels,
      })),
      window: {
        start: windowStart.toISOString(),
        end: now.toISOString(),
      },
    };
  }
}

function toContextAsset(node: AssetGraphNode): InvestigationContextAsset {
  const telemetry = deriveTelemetryHints(node);
  return {
    asset_ref: node.ref,
    asset_id: node.id,
    type_code: node.asset_type,
    name: node.name,
    ...(telemetry ? { telemetry } : {}),
  };
}

function deriveTelemetryHints(
  node: AssetGraphNode,
): InvestigationTelemetryHints | undefined {
  const serviceName = nonEmpty(node.labels.service_name);
  const containerName = nonEmpty(node.labels.container_name);
  const hostName =
    nonEmpty(node.labels.host_name) ?? nonEmpty(node.labels.hostname);

  if (!serviceName && !containerName && !hostName) {
    return undefined;
  }
  return {
    ...(serviceName ? { service_name: serviceName } : {}),
    ...(containerName ? { container_name: containerName } : {}),
    ...(hostName ? { host_name: hostName } : {}),
  };
}

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
