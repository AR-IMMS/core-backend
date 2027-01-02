import { Logger } from '@nestjs/common';
import type {
  AssetId,
  AssetTopologyBatchQueries,
} from '@modules/asset-topology';

const ASSET_UUID_RE =
  /^asset:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
const MAX_CACHE_ENTRIES = 2_000;
export const POSITIVE_NAME_TTL_MS = 5 * 60_000;
export const NEGATIVE_NAME_TTL_MS = 45_000;

interface CacheEntry {
  /** `null` represents a negative cache entry for a missing/unsynced asset ID. */
  readonly name: string | null;
  readonly expiresAtMs: number;
}

/**
 * Bounded in-memory cache resolving `asset:<uuid>` references to human-readable
 * asset names via a single batch query. Negative-caches unknown IDs briefly so
 * alert storms for unsynced assets do not hammer MongoDB.
 */
export class AssetDisplayNameCache {
  private readonly logger = new Logger(AssetDisplayNameCache.name);
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly batchQueries?: AssetTopologyBatchQueries,
    private readonly now: () => number = () => Date.now(),
    private readonly positiveTtlMs: number = POSITIVE_NAME_TTL_MS,
    private readonly negativeTtlMs: number = NEGATIVE_NAME_TTL_MS,
    private readonly maxEntries: number = MAX_CACHE_ENTRIES,
  ) {}

  async resolveAssetNames(
    refs: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    const resolved = new Map<string, string>();
    if (!this.batchQueries || refs.length === 0) {
      return resolved;
    }

    const nowMs = this.now();
    const missingIds: AssetId[] = [];
    const missingIdSet = new Set<string>();
    const refToId = new Map<string, string>();

    for (const rawRef of refs) {
      const ref = rawRef.trim();
      const match = ASSET_UUID_RE.exec(ref);
      if (!match?.[1]) {
        continue;
      }
      const id = match[1];
      const key = id.toLowerCase();
      refToId.set(ref, key);

      const cached = this.cache.get(key);
      if (cached && cached.expiresAtMs > nowMs) {
        if (cached.name) {
          resolved.set(ref, cached.name);
        }
        continue;
      }
      if (cached) {
        this.cache.delete(key);
      }
      if (!missingIdSet.has(key)) {
        missingIdSet.add(key);
        missingIds.push(id as AssetId);
      }
    }

    if (missingIds.length > 0) {
      try {
        const assets = await this.batchQueries.getAssets(missingIds);
        const foundKeys = new Set<string>();
        for (const asset of assets) {
          const idKey = String(asset.id).toLowerCase();
          const humanName =
            asset.name?.trim() || asset.hardware?.hostname?.trim() || null;
          foundKeys.add(idKey);
          this.setEntry(
            idKey,
            humanName,
            humanName ? this.positiveTtlMs : this.negativeTtlMs,
            nowMs,
          );
        }
        for (const requestedId of missingIds) {
          const idKey = String(requestedId).toLowerCase();
          if (!foundKeys.has(idKey)) {
            this.setEntry(idKey, null, this.negativeTtlMs, nowMs);
          }
        }
      } catch (error) {
        // Fail-safe: never fail alert ingestion and never negative-cache transient DB errors.
        this.logger.warn(
          `Asset batch name lookup failed for ${missingIds.length} id(s): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    for (const [ref, idKey] of refToId.entries()) {
      if (resolved.has(ref)) {
        continue;
      }
      const entry = this.cache.get(idKey);
      if (entry && entry.expiresAtMs > nowMs && entry.name) {
        resolved.set(ref, entry.name);
      }
    }

    return resolved;
  }

  async resolveTitleTarget(
    assetRef: string | null | undefined,
    fallbackLabel: string,
  ): Promise<string> {
    if (!assetRef || !assetRef.trim()) {
      return fallbackLabel;
    }
    const trimmed = assetRef.trim();
    const resolved = await this.resolveAssetNames([trimmed]);
    return resolved.get(trimmed) ?? trimmed;
  }

  private setEntry(
    key: string,
    name: string | null,
    ttlMs: number,
    nowMs: number,
  ): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, { name, expiresAtMs: nowMs + ttlMs });
  }
}
