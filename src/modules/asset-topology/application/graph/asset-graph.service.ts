import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  UNIT_OF_WORK_PORT,
  type AuditFactV2,
  type OutboxWriterPort,
  type UnitOfWorkPort,
} from '@platform/events';
import type {
  AssetGraphEdge,
  AssetGraphNode,
  AssetGraphQueriesPort,
  AssetGraphSnapshot,
  AssetRef,
  BlastRadiusImpact,
  BlastRadiusResult,
  ExplicitGraphEdgeKind,
  GraphEdgeKind,
  LocationScope,
  TargetOperationalState,
  TelemetryTargetHint,
  TelemetryTargetResolution,
} from '../../contracts/asset-graph.contract';
import {
  ASSET_GRAPH_CLOCK,
  ASSET_GRAPH_ID_GENERATOR,
  ASSET_GRAPH_STORE,
} from './asset-graph-store.token';
import type {
  AssetGraphReadDataset,
  AssetGraphStorePort,
  GraphWorkloadRecord,
  StoredGraphRelation,
} from './asset-graph-store.port';
import {
  AssetGraphNodeNotFoundError,
  AssetGraphRelationNotFoundError,
  AssetGraphValidationError,
} from './asset-graph.errors';

export interface GraphActor {
  readonly type: string;
  readonly id: string;
  readonly context?: {
    readonly request_id?: string;
    readonly trace_id?: string;
  };
}

export interface CreateGraphRelationCommand {
  readonly srcRef: AssetRef;
  readonly dstRef: AssetRef;
  readonly kind: ExplicitGraphEdgeKind;
  readonly weight?: number;
  readonly idempotencyKey?: string;
}

const ASSET_TYPE_CODE_BY_ID: Readonly<Record<string, string>> = {
  'type-node': 'NODE',
  'type-pdu': 'PDU',
  'type-cooling': 'COOLING',
};

@Injectable()
export class AssetGraphService implements AssetGraphQueriesPort {
  constructor(
    @Inject(ASSET_GRAPH_STORE) private readonly store: AssetGraphStorePort,
    @Inject(UNIT_OF_WORK_PORT) private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    @Inject(ASSET_GRAPH_CLOCK)
    private readonly now: () => Date = () => new Date(),
    @Inject(ASSET_GRAPH_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
  ) {}

  async getSnapshot(scope?: {
    readonly site_id?: string;
  }): Promise<AssetGraphSnapshot> {
    const dataset = await this.store.loadDataset();
    return this.buildSnapshot(dataset, scope?.site_id);
  }

  async computeBlastRadius(
    rootRef: AssetRef,
    maxDepth = 2,
  ): Promise<BlastRadiusResult | null> {
    const clampedDepth = Math.max(1, Math.min(6, Math.trunc(maxDepth)));
    const snapshot = await this.getSnapshot();
    return computeBlastRadiusFromSnapshot(snapshot, rootRef, clampedDepth);
  }

  async resolveAndComputeBlastRadius(
    rawRef: string,
    maxDepth = 2,
  ): Promise<BlastRadiusResult | null> {
    const trimmed = normalizeNonEmpty(rawRef);
    if (!trimmed) {
      return null;
    }
    const clampedDepth = Math.max(1, Math.min(6, Math.trunc(maxDepth)));
    const snapshot = await this.getSnapshot();
    const resolvedRef = resolveGraphRefFromSnapshot(snapshot, trimmed);
    if (!resolvedRef) {
      return null;
    }
    return computeBlastRadiusFromSnapshot(snapshot, resolvedRef, clampedDepth);
  }

  async computeUndirectedDistance(
    refA: AssetRef,
    refB: AssetRef,
    maxHops = 2,
  ): Promise<number | null> {
    const snapshot = await this.getSnapshot();
    const nodeRefs = new Set(snapshot.nodes.map((node) => node.ref));
    if (!nodeRefs.has(refA) || !nodeRefs.has(refB)) {
      return null;
    }
    if (refA === refB) {
      return 0;
    }
    const clampedHops = Math.max(1, Math.min(10, Math.trunc(maxHops)));
    const adjacency = new Map<AssetRef, Set<AssetRef>>();
    for (const edge of snapshot.edges) {
      const a = adjacency.get(edge.src_ref) ?? new Set<AssetRef>();
      a.add(edge.dst_ref);
      adjacency.set(edge.src_ref, a);

      const b = adjacency.get(edge.dst_ref) ?? new Set<AssetRef>();
      b.add(edge.src_ref);
      adjacency.set(edge.dst_ref, b);
    }

    const visited = new Set<AssetRef>([refA]);
    const queue: Array<{ readonly ref: AssetRef; readonly distance: number }> =
      [{ ref: refA, distance: 0 }];

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current.distance >= clampedHops) {
        continue;
      }
      const neighbors = adjacency.get(current.ref);
      if (!neighbors) {
        continue;
      }
      for (const next of neighbors) {
        if (next === refB) {
          return current.distance + 1;
        }
        if (!visited.has(next)) {
          visited.add(next);
          queue.push({ ref: next, distance: current.distance + 1 });
        }
      }
    }
    return null;
  }

  async computeCausalDistance(
    refA: AssetRef,
    refB: AssetRef,
    maxHops = 2,
    preloadedSnapshot?: AssetGraphSnapshot,
  ): Promise<number | null> {
    const snapshot = preloadedSnapshot ?? (await this.getSnapshot());
    const nodeRefs = new Set(snapshot.nodes.map((node) => node.ref));
    if (!nodeRefs.has(refA) || !nodeRefs.has(refB)) {
      return null;
    }
    if (refA === refB) {
      return 0;
    }
    const clampedHops = Math.max(1, Math.min(10, Math.trunc(maxHops)));
    const adjacency = buildImpactAdjacency(snapshot.edges);

    const dAB = directedDistance(refA, refB, clampedHops, adjacency);
    const dBA = directedDistance(refB, refA, clampedHops, adjacency);
    if (dAB === null) return dBA;
    if (dBA === null) return dAB;
    return Math.min(dAB, dBA);
  }

  async resolveLocationScope(ref: AssetRef): Promise<LocationScope> {
    const snapshot = await this.getSnapshot();
    return this.resolveLocationScopeFromSnapshot(ref, snapshot);
  }

  private resolveLocationScopeFromSnapshot(
    ref: AssetRef,
    snapshot: AssetGraphSnapshot,
  ): LocationScope {
    const nodeByRef = new Map<AssetRef, AssetGraphNode>(
      snapshot.nodes.map((node) => [node.ref, node]),
    );
    if (!nodeByRef.has(ref)) {
      return { site_id: null, room_id: null, rack_id: null, asset_id: null };
    }

    const parentByChild = new Map<AssetRef, AssetRef[]>();
    for (const edge of snapshot.edges) {
      if (edge.kind === 'contains') {
        const list = parentByChild.get(edge.dst_ref) ?? [];
        list.push(edge.src_ref);
        parentByChild.set(edge.dst_ref, list);
      } else if (edge.kind === 'runs_on') {
        const list = parentByChild.get(edge.src_ref) ?? [];
        list.push(edge.dst_ref);
        parentByChild.set(edge.src_ref, list);
      }
    }

    let siteId: string | null = null;
    let roomId: string | null = null;
    let rackId: string | null = null;
    let assetId: string | null = null;
    const visited = new Set<AssetRef>([ref]);
    const queue: AssetRef[] = [ref];

    while (queue.length > 0) {
      const currentRef = queue.shift()!;
      const node = nodeByRef.get(currentRef);
      if (node) {
        if (node.kind === 'site' && !siteId) siteId = node.id;
        if (node.kind === 'room' && !roomId) roomId = node.id;
        if (node.kind === 'rack' && !rackId) rackId = node.id;
        if (node.kind === 'asset' && !assetId) assetId = node.id;
      }
      for (const parentRef of parentByChild.get(currentRef) ?? []) {
        if (!visited.has(parentRef)) {
          visited.add(parentRef);
          queue.push(parentRef);
        }
      }
    }

    return {
      site_id: siteId,
      room_id: roomId,
      rack_id: rackId,
      asset_id: assetId,
    };
  }

  private buildLinkedResolution(
    ref: AssetRef,
    matchReason: Extract<
      TelemetryTargetResolution,
      { link_status: 'LINKED' }
    >['match_reason'],
    snapshot: AssetGraphSnapshot,
    dataset: AssetGraphReadDataset,
  ): TelemetryTargetResolution {
    return {
      link_status: 'LINKED',
      asset_ref: ref,
      graph_version: snapshot.graph_version,
      match_reason: matchReason,
      target_lifecycle_state: resolveTargetOperationalState(ref, dataset),
      correlation_scope_key: resolveCorrelationScopeKey(ref, snapshot),
      location_scope: this.resolveLocationScopeFromSnapshot(ref, snapshot),
    };
  }

  async resolveTelemetryTarget(
    hint: TelemetryTargetHint,
  ): Promise<TelemetryTargetResolution> {
    const dataset = await this.store.loadDataset();
    const snapshot = this.buildSnapshot(dataset);
    const nodeByRef = new Map<AssetRef, AssetGraphNode>(
      snapshot.nodes.map((node) => [node.ref, node]),
    );

    const explicitRef = normalizeNonEmpty(hint.asset_ref);
    if (explicitRef && nodeByRef.has(explicitRef as AssetRef)) {
      return this.buildLinkedResolution(
        explicitRef as AssetRef,
        'explicit_asset_ref',
        snapshot,
        dataset,
      );
    }

    const explicitAssetId = normalizeNonEmpty(hint.asset_id);
    if (explicitAssetId) {
      const candidate = `asset:${explicitAssetId}` as AssetRef;
      if (nodeByRef.has(candidate)) {
        return this.buildLinkedResolution(
          candidate,
          'explicit_asset_id',
          snapshot,
          dataset,
        );
      }
    }

    const nodeId = normalizeNonEmpty(hint.node_id);

    const serviceName = normalizeNonEmpty(hint.service_name);
    if (serviceName) {
      const loweredService = serviceName.toLowerCase();
      const workload = findMatchingWorkload(
        dataset.workloads,
        (w) =>
          w.serviceName === serviceName ||
          w.serviceName.toLowerCase() === loweredService,
        nodeId,
      );
      if (workload) {
        const ref = `workload:${workload.id}` as AssetRef;
        if (nodeByRef.has(ref)) {
          return this.buildLinkedResolution(
            ref,
            'workload_service',
            snapshot,
            dataset,
          );
        }
      }
    }

    const containerName = normalizeNonEmpty(hint.container_name);
    if (containerName) {
      const loweredContainer = containerName.toLowerCase();
      const workload = findMatchingWorkload(
        dataset.workloads,
        (w) =>
          Boolean(w.containerName) &&
          (w.containerName === containerName ||
            w.containerName!.toLowerCase() === loweredContainer),
        nodeId,
      );
      if (workload) {
        const ref = `workload:${workload.id}` as AssetRef;
        if (nodeByRef.has(ref)) {
          return this.buildLinkedResolution(
            ref,
            'container_to_workload',
            snapshot,
            dataset,
          );
        }
      }
    }

    if (nodeId) {
      const asset = dataset.assets.find(
        (item) =>
          item.id === nodeId &&
          item.lifecycleState !== 'RETIRED' &&
          ASSET_TYPE_CODE_BY_ID[item.assetTypeId] === 'NODE',
      );
      if (asset) {
        const ref = `asset:${asset.id}` as AssetRef;
        if (nodeByRef.has(ref)) {
          return this.buildLinkedResolution(ref, 'node_id', snapshot, dataset);
        }
      }
    }

    const hostName = normalizeNonEmpty(hint.host_name);
    if (hostName) {
      const lowered = hostName.toLowerCase();
      const asset = dataset.assets.find((item) => {
        if (item.lifecycleState === 'RETIRED') return false;
        const candidates = [
          item.id,
          item.name,
          item.labels?.hostname,
          item.labels?.host_name,
        ].filter((v): v is string => typeof v === 'string' && v.length > 0);
        return candidates.some((c) => c.toLowerCase() === lowered);
      });
      if (asset) {
        const ref = `asset:${asset.id}` as AssetRef;
        if (nodeByRef.has(ref)) {
          return this.buildLinkedResolution(
            ref,
            'asset_hostname_or_label',
            snapshot,
            dataset,
          );
        }
      }
    }

    return {
      link_status: 'UNRESOLVED',
      asset_ref: null,
      graph_version: snapshot.graph_version,
      match_reason: null,
    };
  }

  async createRelation(
    input: CreateGraphRelationCommand,
    actor: GraphActor,
  ): Promise<StoredGraphRelation> {
    if (input.srcRef === input.dstRef) {
      throw new AssetGraphValidationError(
        'Self-referential Asset Graph relations are not allowed',
      );
    }

    return this.unitOfWork.run(async (context) => {
      if (input.idempotencyKey) {
        const existing = await this.store.findRelationByIdempotencyKey(
          input.idempotencyKey,
          context,
        );
        if (existing) {
          return existing;
        }
      }

      const dataset = await this.store.loadDataset(context);
      const snapshot = this.buildSnapshot(dataset);
      const nodeRefs = new Set(snapshot.nodes.map((n) => n.ref));

      if (!nodeRefs.has(input.srcRef)) {
        throw new AssetGraphNodeNotFoundError(input.srcRef);
      }
      if (!nodeRefs.has(input.dstRef)) {
        throw new AssetGraphNodeNotFoundError(input.dstRef);
      }

      const created = await this.store.createRelation(
        {
          id: `rel-${this.generateId()}`,
          srcRef: input.srcRef,
          dstRef: input.dstRef,
          kind: input.kind,
          weight: input.weight ?? 1.0,
          idempotencyKey: input.idempotencyKey,
          createdAt: this.now(),
        },
        context,
      );

      await this.outbox.append(
        this.relationAuditFact(
          actor,
          created,
          'asset_topology.graph_relation.created',
          [
            { field: 'kind', after: created.kind },
            { field: 'src_ref', after: created.srcRef },
            { field: 'dst_ref', after: created.dstRef },
            { field: 'weight', after: created.weight },
          ],
        ),
        context,
      );
      return created;
    });
  }

  async deleteRelation(
    relationId: string,
    actor: GraphActor,
  ): Promise<StoredGraphRelation> {
    return this.unitOfWork.run(async (context) => {
      const deleted = await this.store.deleteRelationById(relationId, context);
      if (!deleted) {
        throw new AssetGraphRelationNotFoundError(relationId);
      }

      await this.outbox.append(
        this.relationAuditFact(
          actor,
          deleted,
          'asset_topology.graph_relation.deleted',
          [
            { field: 'kind', before: deleted.kind },
            { field: 'src_ref', before: deleted.srcRef },
            { field: 'dst_ref', before: deleted.dstRef },
          ],
        ),
        context,
      );
      return deleted;
    });
  }

  private buildSnapshot(
    dataset: AssetGraphReadDataset,
    siteIdFilter?: string,
  ): AssetGraphSnapshot {
    const rawNodes: AssetGraphNode[] = [];
    const rawEdges: AssetGraphEdge[] = [];

    const activeSiteIds = new Set(dataset.sites.map((s) => s.id));
    for (const site of dataset.sites) {
      rawNodes.push({
        ref: `site:${site.id}`,
        kind: 'site',
        id: site.id,
        name: site.name,
        status: 'ACTIVE',
        asset_type: 'SITE',
        labels: {},
      });
    }

    const roomSiteById = new Map<string, string>();
    for (const room of dataset.rooms) {
      roomSiteById.set(room.id, room.siteId);
      rawNodes.push({
        ref: `room:${room.id}`,
        kind: 'room',
        id: room.id,
        name: room.name,
        status: room.status,
        asset_type: 'ROOM',
        labels: { site_id: room.siteId },
      });
      if (activeSiteIds.has(room.siteId)) {
        rawEdges.push({
          id: `derived:contains:site:${room.siteId}->room:${room.id}`,
          kind: 'contains',
          src_ref: `site:${room.siteId}`,
          dst_ref: `room:${room.id}`,
          weight: 1.0,
          source: 'derived',
        });
      }
    }

    const rackIds = new Set(dataset.racks.map((r) => r.id));
    for (const rack of dataset.racks) {
      rawNodes.push({
        ref: `rack:${rack.id}`,
        kind: 'rack',
        id: rack.id,
        name: rack.name,
        status: rack.status,
        asset_type: 'RACK',
        labels: {
          u_capacity: String(rack.uCapacity),
          ...(rack.roomId ? { room_id: rack.roomId } : {}),
        },
      });
      if (rack.roomId && roomSiteById.has(rack.roomId)) {
        rawEdges.push({
          id: `derived:contains:room:${rack.roomId}->rack:${rack.id}`,
          kind: 'contains',
          src_ref: `room:${rack.roomId}`,
          dst_ref: `rack:${rack.id}`,
          weight: 1.0,
          source: 'derived',
        });
      }
    }

    const activeAssetIds = new Set(dataset.assets.map((a) => a.id));
    for (const asset of dataset.assets) {
      rawNodes.push({
        ref: `asset:${asset.id}`,
        kind: 'asset',
        id: asset.id,
        name: asset.name,
        status: asset.lifecycleState,
        asset_type: ASSET_TYPE_CODE_BY_ID[asset.assetTypeId] ?? null,
        labels: {
          ...(asset.labels ?? {}),
          ...(asset.agentId ? { agent_id: asset.agentId } : {}),
          ...(asset.rackId ? { rack_id: asset.rackId } : {}),
          ...(asset.uPosition !== null
            ? { u_position: String(asset.uPosition) }
            : {}),
        },
      });
      if (asset.rackId && rackIds.has(asset.rackId)) {
        rawEdges.push({
          id: `derived:contains:rack:${asset.rackId}->asset:${asset.id}`,
          kind: 'contains',
          src_ref: `rack:${asset.rackId}`,
          dst_ref: `asset:${asset.id}`,
          weight: 1.0,
          source: 'derived',
        });
      }
    }

    for (const workload of dataset.workloads) {
      rawNodes.push({
        ref: `workload:${workload.id}`,
        kind: 'workload',
        id: workload.id,
        name: workload.name,
        status: workload.status,
        asset_type: 'WORKLOAD',
        labels: {
          ...(workload.labels ?? {}),
          service_name: workload.serviceName,
          host_asset_id: workload.hostAssetId,
          ...(workload.containerName
            ? { container_name: workload.containerName }
            : {}),
        },
      });
      if (activeAssetIds.has(workload.hostAssetId)) {
        rawEdges.push({
          id: `derived:runs_on:workload:${workload.id}->asset:${workload.hostAssetId}`,
          kind: 'runs_on',
          src_ref: `workload:${workload.id}`,
          dst_ref: `asset:${workload.hostAssetId}`,
          weight: 1.0,
          source: 'derived',
        });
      }
    }

    const fullNodeRefs = new Set(rawNodes.map((node) => node.ref));
    for (const relation of dataset.relations) {
      if (
        fullNodeRefs.has(relation.srcRef) &&
        fullNodeRefs.has(relation.dstRef)
      ) {
        rawEdges.push({
          id: relation.id,
          kind: relation.kind,
          src_ref: relation.srcRef,
          dst_ref: relation.dstRef,
          weight: relation.weight,
          source: 'explicit',
        });
      }
    }

    let scopedNodes = rawNodes;
    let scopedEdges = rawEdges;

    if (siteIdFilter) {
      const allowedRefs = this.collectSiteRefs(dataset, siteIdFilter);
      scopedNodes = rawNodes.filter((n) => allowedRefs.has(n.ref));
      scopedEdges = rawEdges.filter(
        (e) => allowedRefs.has(e.src_ref) && allowedRefs.has(e.dst_ref),
      );
    }

    const nodes = [...scopedNodes].sort((a, b) => a.ref.localeCompare(b.ref));
    const edges = [...scopedEdges].sort((a, b) => a.id.localeCompare(b.id));
    const versionDigest = createHash('sha256')
      .update(JSON.stringify({ nodes, edges }))
      .digest('hex')
      .slice(0, 16);

    return {
      graph_version: `agv1_${versionDigest}`,
      generated_at: this.now().toISOString(),
      node_count: nodes.length,
      edge_count: edges.length,
      nodes,
      edges,
    };
  }

  private collectSiteRefs(
    dataset: AssetGraphReadDataset,
    siteId: string,
  ): Set<AssetRef> {
    const refs = new Set<AssetRef>();
    if (!dataset.sites.some((s) => s.id === siteId)) {
      return refs;
    }
    refs.add(`site:${siteId}`);
    const roomIds = new Set(
      dataset.rooms.filter((r) => r.siteId === siteId).map((r) => r.id),
    );
    for (const roomId of roomIds) {
      refs.add(`room:${roomId}`);
    }
    const rackIds = new Set(
      dataset.racks
        .filter((r) => r.roomId !== null && roomIds.has(r.roomId))
        .map((r) => r.id),
    );
    for (const rackId of rackIds) {
      refs.add(`rack:${rackId}`);
    }
    const assetIds = new Set(
      dataset.assets
        .filter((a) => a.rackId !== null && rackIds.has(a.rackId))
        .map((a) => a.id),
    );
    for (const assetId of assetIds) {
      refs.add(`asset:${assetId}`);
    }
    for (const workload of dataset.workloads) {
      if (assetIds.has(workload.hostAssetId)) {
        refs.add(`workload:${workload.id}`);
      }
    }
    return refs;
  }

  private relationAuditFact(
    actor: GraphActor,
    relation: StoredGraphRelation,
    action: string,
    changes: AuditFactV2['payload']['changes'],
  ): AuditFactV2 {
    return {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: 'asset-topology',
      occurred_at: this.now().toISOString(),
      resource: {
        type: 'asset-topology.graph-relation',
        id: relation.id,
        sequence: relation.auditSequence,
      },
      payload: {
        actor: { type: actor.type, id: actor.id },
        action,
        changes,
      },
      context: actor.context ?? {},
    };
  }
}

function computeBlastRadiusFromSnapshot(
  snapshot: AssetGraphSnapshot,
  rootRef: AssetRef,
  clampedDepth: number,
): BlastRadiusResult | null {
  const nodeByRef = new Map<AssetRef, AssetGraphNode>(
    snapshot.nodes.map((node) => [node.ref, node]),
  );
  if (!nodeByRef.has(rootRef)) {
    return null;
  }

  // Impact flows downward along physical `contains` (rack -> asset) and in
  // reverse along dependency edges (`runs_on`, `powered_by`, `cooled_by`,
  // `depends_on` where src depends on dst).
  const adjacency = buildImpactAdjacency(snapshot.edges);
  for (const bucket of adjacency.values()) {
    bucket.sort((a, b) => a.target.localeCompare(b.target));
  }

  const visited = new Set<AssetRef>([rootRef]);
  const queue: Array<{
    readonly ref: AssetRef;
    readonly distance: number;
    readonly path: readonly GraphEdgeKind[];
  }> = [{ ref: rootRef, distance: 0, path: [] }];
  const impacted: BlastRadiusImpact[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.distance >= clampedDepth) {
      continue;
    }
    const neighbors = adjacency.get(current.ref) ?? [];
    for (const next of neighbors) {
      if (visited.has(next.target)) {
        continue;
      }
      visited.add(next.target);
      const nextNode = nodeByRef.get(next.target);
      if (!nextNode) {
        continue;
      }
      const distance = current.distance + 1;
      const path = [...current.path, next.edgeKind];
      impacted.push({
        asset_ref: nextNode.ref,
        kind: nextNode.kind,
        name: nextNode.name,
        distance,
        path_edge_kinds: path,
      });
      queue.push({ ref: next.target, distance, path });
    }
  }

  return {
    root_asset_ref: rootRef,
    graph_version: snapshot.graph_version,
    max_depth: clampedDepth,
    impacted,
  };
}

function resolveGraphRefFromSnapshot(
  snapshot: AssetGraphSnapshot,
  rawRef: string,
): AssetRef | null {
  const exactRef = snapshot.nodes.find((node) => node.ref === rawRef);
  if (exactRef) {
    return exactRef.ref;
  }

  const needle = rawRef.replace(/^(?:node|asset):/i, '').trim();
  if (!needle) {
    return null;
  }

  const byAssetRef = snapshot.nodes.find(
    (node) => node.ref === `asset:${needle}`,
  );
  if (byAssetRef) {
    return byAssetRef.ref;
  }

  const needleLower = needle.toLowerCase();
  const exactMatch = (node: AssetGraphNode): boolean => {
    const candidates = [
      node.id,
      node.name,
      node.labels.node_id,
      node.labels.host_name,
      node.labels.hostname,
    ];
    return candidates.some(
      (value) =>
        typeof value === 'string' && value.toLowerCase() === needleLower,
    );
  };

  const exactMatches = snapshot.nodes.filter(exactMatch);
  if (exactMatches.length === 1) {
    return exactMatches[0].ref;
  }
  if (exactMatches.length > 1) {
    const preferredAsset = exactMatches.filter((node) => node.kind === 'asset');
    if (preferredAsset.length === 1) {
      return preferredAsset[0].ref;
    }
    return null;
  }

  const partialMatches = snapshot.nodes.filter((node) => {
    const candidates = [
      node.name,
      node.labels.node_id,
      node.labels.host_name,
      node.labels.hostname,
    ];
    return candidates.some(
      (value) =>
        typeof value === 'string' && value.toLowerCase().includes(needleLower),
    );
  });
  return partialMatches.length === 1 ? partialMatches[0].ref : null;
}

function buildImpactAdjacency(
  edges: readonly AssetGraphEdge[],
): Map<
  AssetRef,
  Array<{ readonly target: AssetRef; readonly edgeKind: GraphEdgeKind }>
> {
  const adjacency = new Map<
    AssetRef,
    Array<{ readonly target: AssetRef; readonly edgeKind: GraphEdgeKind }>
  >();
  for (const edge of edges) {
    const fromRef = edge.kind === 'contains' ? edge.src_ref : edge.dst_ref;
    const toRef = edge.kind === 'contains' ? edge.dst_ref : edge.src_ref;
    const bucket = adjacency.get(fromRef) ?? [];
    bucket.push({ target: toRef, edgeKind: edge.kind });
    adjacency.set(fromRef, bucket);
  }
  return adjacency;
}

function directedDistance(
  start: AssetRef,
  target: AssetRef,
  maxHops: number,
  adjacency: Map<
    AssetRef,
    Array<{ readonly target: AssetRef; readonly edgeKind: GraphEdgeKind }>
  >,
): number | null {
  const visited = new Set<AssetRef>([start]);
  const queue: Array<{ readonly ref: AssetRef; readonly distance: number }> = [
    { ref: start, distance: 0 },
  ];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.distance >= maxHops) continue;
    for (const next of adjacency.get(current.ref) ?? []) {
      if (next.target === target) return current.distance + 1;
      if (!visited.has(next.target)) {
        visited.add(next.target);
        queue.push({ ref: next.target, distance: current.distance + 1 });
      }
    }
  }
  return null;
}

function resolveCorrelationScopeKey(
  ref: AssetRef,
  snapshot: AssetGraphSnapshot,
): string {
  const adj = new Map<AssetRef, Set<AssetRef>>();
  for (const edge of snapshot.edges) {
    // Exclude site->room and room->rack containment so independent racks/rooms run in parallel.
    if (edge.kind === 'contains' && !edge.src_ref.startsWith('rack:')) {
      continue;
    }
    const a = adj.get(edge.src_ref) ?? new Set<AssetRef>();
    a.add(edge.dst_ref);
    adj.set(edge.src_ref, a);

    const b = adj.get(edge.dst_ref) ?? new Set<AssetRef>();
    b.add(edge.src_ref);
    adj.set(edge.dst_ref, b);
  }

  const visited = new Set<AssetRef>([ref]);
  const queue: AssetRef[] = [ref];
  let minRef: AssetRef = ref;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.localeCompare(minRef) < 0) {
      minRef = cur;
    }
    for (const next of adj.get(cur) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return `scope:${minRef}`;
}

function resolveTargetOperationalState(
  ref: AssetRef,
  dataset: AssetGraphReadDataset,
): TargetOperationalState {
  if (ref.startsWith('asset:')) {
    const assetId = ref.slice('asset:'.length);
    const asset = dataset.assets.find((a) => a.id === assetId);
    return asset?.lifecycleState === 'MAINTENANCE' ? 'MAINTENANCE' : 'ACTIVE';
  }
  if (ref.startsWith('workload:')) {
    const workloadId = ref.slice('workload:'.length);
    const workload = dataset.workloads.find((w) => w.id === workloadId);
    if (workload) {
      const host = dataset.assets.find((a) => a.id === workload.hostAssetId);
      if (host?.lifecycleState === 'MAINTENANCE') {
        return 'MAINTENANCE';
      }
    }
  }
  return 'ACTIVE';
}

function findMatchingWorkload(
  workloads: readonly GraphWorkloadRecord[],
  predicate: (workload: GraphWorkloadRecord) => boolean,
  nodeId: string | undefined,
): GraphWorkloadRecord | undefined {
  return workloads.find(
    (w) =>
      w.status !== 'INACTIVE' &&
      predicate(w) &&
      (!nodeId || w.hostAssetId === nodeId),
  );
}

function normalizeNonEmpty(value?: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
