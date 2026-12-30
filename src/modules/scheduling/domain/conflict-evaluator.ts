import type { AssetGraphSnapshot } from '@modules/asset-topology';
import type { ChangeFreezeRecord } from './change-freeze';
import type { MaintenanceWindowRecord } from './maintenance-window';
import { resolveDcTimezoneOffsetMinutes } from './rrule-calculator';
import type {
  GuardrailDecision,
  GuardrailFinding,
  PreferredHourWindow,
  SchedulingScopeType,
} from './scheduling.types';

export interface EvaluateGuardrailsInput {
  readonly scopeType: SchedulingScopeType;
  readonly scopeIds: readonly string[];
  readonly startsAtUtc: Date;
  readonly endsAtUtc: Date;
  readonly excludeWindowId?: string;
  readonly graphSnapshot: AssetGraphSnapshot;
  readonly activeFreezes: readonly ChangeFreezeRecord[];
  readonly overlappingWindows: readonly MaintenanceWindowRecord[];
  readonly preferredHours: readonly PreferredHourWindow[];
  readonly maxConcurrentWindowsPerRack: number;
  readonly dcTimezone: string;
}

export interface EvaluateGuardrailsResult {
  readonly resolvedAssetRefs: readonly string[];
  readonly guardrailDecision: GuardrailDecision;
  readonly hardBlocks: readonly GuardrailFinding[];
  readonly softWarnings: readonly GuardrailFinding[];
}

export function expandScopeToAssetRefs(
  scopeType: SchedulingScopeType,
  scopeIds: readonly string[],
  snapshot: AssetGraphSnapshot,
): readonly string[] {
  const normalizedIds = new Set(scopeIds.map((id) => id.trim()));
  if (scopeType === 'ASSET') {
    const refs = new Set<string>();
    for (const id of normalizedIds) {
      refs.add(id.startsWith('asset:') ? id : `asset:${id}`);
    }
    return [...refs].sort();
  }

  const rootPrefix = scopeType.toLowerCase();
  const rootRefs = new Set<string>();
  for (const id of normalizedIds) {
    rootRefs.add(id.startsWith(`${rootPrefix}:`) ? id : `${rootPrefix}:${id}`);
  }

  const childrenByParent = new Map<string, string[]>();
  for (const edge of snapshot.edges) {
    if (edge.kind === 'contains') {
      const list = childrenByParent.get(edge.src_ref) ?? [];
      list.push(edge.dst_ref);
      childrenByParent.set(edge.src_ref, list);
    }
  }

  const visited = new Set<string>(rootRefs);
  const queue = [...rootRefs];
  const assetRefs = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.startsWith('asset:')) {
      assetRefs.add(current);
    }
    for (const child of childrenByParent.get(current) ?? []) {
      if (!visited.has(child)) {
        visited.add(child);
        queue.push(child);
      }
    }
  }

  return [...assetRefs].sort();
}

export function evaluateWindowGuardrails(
  input: EvaluateGuardrailsInput,
): EvaluateGuardrailsResult {
  const resolvedAssetRefs = expandScopeToAssetRefs(
    input.scopeType,
    input.scopeIds,
    input.graphSnapshot,
  );
  const targetSet = new Set(resolvedAssetRefs);

  const hardBlocks: GuardrailFinding[] = [];
  const softWarnings: GuardrailFinding[] = [];

  // 1. HARD_BLOCK: Change Freeze overlap
  for (const freeze of input.activeFreezes) {
    if (freeze.status !== 'ACTIVE') continue;
    if (
      !intervalsOverlap(
        input.startsAtUtc,
        input.endsAtUtc,
        freeze.startsAtUtc,
        freeze.endsAtUtc,
      )
    ) {
      continue;
    }
    const freezeRefs = expandScopeToAssetRefs(
      freeze.scopeType,
      freeze.scopeIds,
      input.graphSnapshot,
    );
    const affected = freezeRefs.filter((ref) => targetSet.has(ref));
    if (affected.length > 0 || scopesOverlapDirectly(input, freeze)) {
      hardBlocks.push({
        code: 'CHANGE_FREEZE_OVERLAP',
        severity: 'HARD_BLOCK',
        message: `Overlaps active Change Freeze "${freeze.title}" (${freeze.freezeId})`,
        downstreamAssetRef: null,
        conflictingIds: [freeze.freezeId],
        affectedAssetRefs: affected.length > 0 ? affected : resolvedAssetRefs,
      });
    }
  }

  const otherOverlappingWindows = input.overlappingWindows.filter(
    (w) =>
      w.windowId !== input.excludeWindowId &&
      (w.status === 'SCHEDULED' || w.status === 'ACTIVE') &&
      intervalsOverlap(
        input.startsAtUtc,
        input.endsAtUtc,
        w.startsAtUtc,
        w.endsAtUtc,
      ),
  );

  // Build supply graph for N+1 redundancy check (D --powered_by|cooled_by--> A)
  const nodeByRef = new Map<string, AssetGraphSnapshot['nodes'][number]>(
    input.graphSnapshot.nodes.map((n) => [n.ref, n]),
  );
  const supplyParents = new Map<
    string,
    { powered_by: Set<string>; cooled_by: Set<string> }
  >();
  const downstreamBySupply = new Map<
    string,
    { powered_by: Set<string>; cooled_by: Set<string> }
  >();

  for (const edge of input.graphSnapshot.edges) {
    if (edge.kind !== 'powered_by' && edge.kind !== 'cooled_by') {
      continue;
    }
    const parents = supplyParents.get(edge.src_ref) ?? {
      powered_by: new Set<string>(),
      cooled_by: new Set<string>(),
    };
    parents[edge.kind].add(edge.dst_ref);
    supplyParents.set(edge.src_ref, parents);

    const children = downstreamBySupply.get(edge.dst_ref) ?? {
      powered_by: new Set<string>(),
      cooled_by: new Set<string>(),
    };
    children[edge.kind].add(edge.src_ref);
    downstreamBySupply.set(edge.dst_ref, children);
  }

  // 2. HARD_BLOCK: N+1 Redundancy loss (powered_by / cooled_by)
  const seenNPlus1 = new Set<string>();
  for (const targetRef of resolvedAssetRefs) {
    const downstreams = downstreamBySupply.get(targetRef);
    if (!downstreams) continue;

    for (const kind of ['powered_by', 'cooled_by'] as const) {
      for (const downstreamRef of downstreams[kind]) {
        const dedupeKey = `${downstreamRef}:${kind}`;
        if (seenNPlus1.has(dedupeKey)) continue;

        const parents = supplyParents.get(downstreamRef)?.[kind];
        if (!parents || parents.size < 2) continue;

        const siblingParents = [...parents].filter((p) => p !== targetRef);
        const conflictingWindowIds = new Set<string>();
        let allSiblingsUnavailable = true;

        for (const sibling of siblingParents) {
          if (targetSet.has(sibling)) {
            continue;
          }
          const siblingNode = nodeByRef.get(sibling);
          if (siblingNode?.status === 'MAINTENANCE') {
            continue;
          }
          const covering = otherOverlappingWindows.filter((w) =>
            w.resolvedAssetRefs.includes(sibling),
          );
          if (covering.length > 0) {
            for (const w of covering) conflictingWindowIds.add(w.windowId);
            continue;
          }
          allSiblingsUnavailable = false;
          break;
        }

        if (allSiblingsUnavailable) {
          seenNPlus1.add(dedupeKey);
          hardBlocks.push({
            code: 'REDUNDANCY_N_PLUS_1_LOSS',
            severity: 'HARD_BLOCK',
            message: `Loss of N+1 ${kind} redundancy for downstream "${downstreamRef}"`,
            downstreamAssetRef: downstreamRef,
            conflictingIds: [...conflictingWindowIds].sort(),
            affectedAssetRefs: [targetRef, ...siblingParents].sort(),
          });
        }
      }
    }
  }

  // 3. SOFT_WARNING: Direct scope overlap
  for (const win of otherOverlappingWindows) {
    const overlapRefs = win.resolvedAssetRefs.filter((r) => targetSet.has(r));
    if (overlapRefs.length > 0) {
      softWarnings.push({
        code: 'DIRECT_SCOPE_OVERLAP',
        severity: 'SOFT_WARNING',
        message: `Overlaps existing MaintenanceWindow "${win.title}" (${win.windowId})`,
        downstreamAssetRef: null,
        conflictingIds: [win.windowId],
        affectedAssetRefs: overlapRefs,
      });
    }
  }

  // 4. SOFT_WARNING: Blast radius overlap via depends_on / runs_on
  const relatedWorkloads = new Set<string>();
  for (const edge of input.graphSnapshot.edges) {
    if (edge.kind !== 'runs_on' && edge.kind !== 'depends_on') continue;
    if (targetSet.has(edge.dst_ref)) relatedWorkloads.add(edge.src_ref);
    if (targetSet.has(edge.src_ref)) relatedWorkloads.add(edge.dst_ref);
  }
  if (relatedWorkloads.size > 0) {
    for (const win of otherOverlappingWindows) {
      const shared = win.resolvedAssetRefs.filter((r) =>
        relatedWorkloads.has(r),
      );
      if (shared.length > 0) {
        softWarnings.push({
          code: 'BLAST_RADIUS_OVERLAP',
          severity: 'SOFT_WARNING',
          message: `Shares dependency/workload blast radius with window "${win.windowId}"`,
          downstreamAssetRef: null,
          conflictingIds: [win.windowId],
          affectedAssetRefs: shared,
        });
      }
    }
  }

  // 5. SOFT_WARNING: Rack concurrency exceeded
  const rackParents = new Map<string, string>();
  for (const edge of input.graphSnapshot.edges) {
    if (edge.kind === 'contains' && edge.src_ref.startsWith('rack:')) {
      rackParents.set(edge.dst_ref, edge.src_ref);
    }
  }
  const targetRacks = new Set<string>();
  for (const ref of resolvedAssetRefs) {
    const rack = rackParents.get(ref);
    if (rack) targetRacks.add(rack);
  }
  for (const rackRef of targetRacks) {
    const concurrentIds = otherOverlappingWindows
      .filter((w) =>
        w.resolvedAssetRefs.some((r) => rackParents.get(r) === rackRef),
      )
      .map((w) => w.windowId);
    if (concurrentIds.length + 1 > input.maxConcurrentWindowsPerRack) {
      softWarnings.push({
        code: 'RACK_CONCURRENCY_EXCEEDED',
        severity: 'SOFT_WARNING',
        message: `Exceeds max_concurrent_windows_per_rack (${input.maxConcurrentWindowsPerRack}) on ${rackRef}`,
        downstreamAssetRef: null,
        conflictingIds: concurrentIds,
        affectedAssetRefs: [rackRef],
      });
    }
  }

  // 6. SOFT_WARNING: Outside DC preferred hours
  if (
    input.preferredHours.length > 0 &&
    !isWithinPreferredHours(
      input.startsAtUtc,
      input.endsAtUtc,
      input.preferredHours,
      input.dcTimezone,
    )
  ) {
    softWarnings.push({
      code: 'OUTSIDE_PREFERRED_HOURS',
      severity: 'SOFT_WARNING',
      message: `Scheduled interval falls outside DC preferred maintenance hours (${input.dcTimezone})`,
      downstreamAssetRef: null,
      conflictingIds: [],
      affectedAssetRefs: resolvedAssetRefs,
    });
  }

  const guardrailDecision: GuardrailDecision =
    softWarnings.length > 0 ? 'SOFT_WARNING_ACKNOWLEDGED' : 'CLEAR';

  return {
    resolvedAssetRefs,
    guardrailDecision,
    hardBlocks,
    softWarnings,
  };
}

function intervalsOverlap(
  aStart: Date,
  aEnd: Date,
  bStart: Date,
  bEnd: Date,
): boolean {
  return aStart.getTime() < bEnd.getTime() && aEnd.getTime() > bStart.getTime();
}

function scopesOverlapDirectly(
  input: EvaluateGuardrailsInput,
  freeze: ChangeFreezeRecord,
): boolean {
  if (input.scopeType !== freeze.scopeType) return false;
  const freezeIds = new Set(freeze.scopeIds);
  return input.scopeIds.some((id) => freezeIds.has(id));
}

function isWithinPreferredHours(
  startsAtUtc: Date,
  endsAtUtc: Date,
  preferredHours: readonly PreferredHourWindow[],
  dcTimezone: string,
): boolean {
  const offsetMs = resolveDcTimezoneOffsetMinutes(dcTimezone) * 60_000;
  const startLocal = new Date(startsAtUtc.getTime() + offsetMs);
  const endLocal = new Date(endsAtUtc.getTime() + offsetMs);
  if (
    startLocal.getUTCFullYear() !== endLocal.getUTCFullYear() ||
    startLocal.getUTCMonth() !== endLocal.getUTCMonth() ||
    startLocal.getUTCDate() !== endLocal.getUTCDate()
  ) {
    return false;
  }
  const day = startLocal.getUTCDay();
  const startHhmm = toHhmm(startLocal);
  const endHhmm = toHhmm(endLocal);
  return preferredHours.some(
    (slot) =>
      slot.dayOfWeek === day &&
      startHhmm >= slot.startHhmm &&
      endHhmm <= slot.endHhmm,
  );
}

function toHhmm(localDate: Date): string {
  const hh = String(localDate.getUTCHours()).padStart(2, '0');
  const mm = String(localDate.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}
