import { createHash } from 'node:crypto';
import type { AuditRecord } from './audit-record';

export const GENESIS_AUDIT_HASH = '0'.repeat(64);

export interface AuditHashChainVerificationResult {
  readonly valid: boolean;
  readonly checked_count: number;
  readonly broken_at_seq?: number;
  readonly broken_event_id?: string;
  readonly latest_seq?: number;
  readonly latest_hash?: string;
}

/** Computes a deterministic SHA-256 hash linking one AuditRecord to its predecessor. */
export function computeAuditEntryHash(
  record: AuditRecord,
  chainSeq: number,
  prevHash: string,
): string {
  const canonical = JSON.stringify({
    chain_seq: chainSeq,
    prev_hash: prevHash,
    event_id: record.eventId,
    event_type: record.eventType,
    event_version: record.eventVersion,
    producer: record.producer,
    actor: record.actor,
    action: record.action,
    resource: record.resource,
    occurred_at: record.occurredAt.toISOString(),
    context: record.context,
    changes: record.changes,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/** Verifies sequential SHA-256 hash links across ordered hash-chained audit records. */
export function verifyAuditHashChain(
  records: readonly AuditRecord[],
): AuditHashChainVerificationResult {
  const chained = records
    .filter((r) => typeof r.chainSeq === 'number')
    .sort((a, b) => (a.chainSeq ?? 0) - (b.chainSeq ?? 0));

  if (chained.length === 0) {
    return { valid: true, checked_count: 0 };
  }

  let expectedPrev = GENESIS_AUDIT_HASH;
  let expectedSeq = chained[0].chainSeq ?? 1;
  if (expectedSeq !== 1 && chained[0].prevHash) {
    // Allow partial window verification anchored cleanly at first sampled prevHash.
    expectedPrev = chained[0].prevHash;
  }

  for (const rec of chained) {
    const seq = rec.chainSeq ?? 0;
    if (seq !== expectedSeq || rec.prevHash !== expectedPrev) {
      return {
        valid: false,
        checked_count: chained.indexOf(rec),
        broken_at_seq: seq,
        broken_event_id: rec.eventId,
      };
    }
    const recomputed = computeAuditEntryHash(rec, seq, rec.prevHash);
    if (rec.entryHash !== recomputed) {
      return {
        valid: false,
        checked_count: chained.indexOf(rec),
        broken_at_seq: seq,
        broken_event_id: rec.eventId,
      };
    }
    expectedPrev = rec.entryHash;
    expectedSeq = seq + 1;
  }

  const last = chained.at(-1)!;
  return {
    valid: true,
    checked_count: chained.length,
    latest_seq: last.chainSeq,
    latest_hash: last.entryHash,
  };
}

/** Formats serialized audit records as newline-delimited JSON (NDJSON) for SIEM ingestion. */
export function formatAuditRecordsAsNdjson(
  records: readonly (AuditRecord & { readonly recordedAt?: Date })[],
): string {
  return records
    .map((r) =>
      JSON.stringify({
        event_id: r.eventId,
        event_type: r.eventType,
        event_schema_version: r.eventVersion,
        producer: r.producer,
        occurred_at: r.occurredAt.toISOString(),
        recorded_at: r.recordedAt?.toISOString(),
        actor: r.actor,
        action: r.action,
        resource: r.resource,
        changes: r.changes,
        context: r.context,
        chain_seq: r.chainSeq,
        prev_hash: r.prevHash,
        entry_hash: r.entryHash,
      }),
    )
    .join('\n');
}

function escapeCefExtension(raw: string): string {
  return raw
    .replaceAll('\\', '\\\\')
    .replaceAll('=', '\\=')
    .replaceAll('\n', ' ')
    .replaceAll('\r', ' ');
}

function escapeCefHeader(raw: string): string {
  return raw.replaceAll('\\', '\\\\').replaceAll('|', '\\|');
}

/** Formats audit records as ArcSight Common Event Format (CEF:0) lines. */
export function formatAuditRecordsAsCef(
  records: readonly AuditRecord[],
): string {
  return records
    .map((r) => {
      const actionHeader = escapeCefHeader(r.action);
      const ext = [
        `rt=${r.occurredAt.getTime()}`,
        `externalId=${escapeCefExtension(r.eventId)}`,
        `cat=${escapeCefExtension(r.producer)}`,
        `suser=${escapeCefExtension(r.actor.id)}`,
        `cs1Label=actorType`,
        `cs1=${escapeCefExtension(r.actor.type)}`,
        `cs2Label=resourceType`,
        `cs2=${escapeCefExtension(r.resource.type)}`,
        `cs3Label=resourceId`,
        `cs3=${escapeCefExtension(r.resource.id)}`,
      ];
      if (r.chainSeq !== undefined)
        ext.push(`cn1Label=chainSeq`, `cn1=${r.chainSeq}`);
      if (r.entryHash)
        ext.push(
          `cs4Label=entryHash`,
          `cs4=${escapeCefExtension(r.entryHash)}`,
        );
      return `CEF:0|AR-IMMS|ControlPlane|0.2|${actionHeader}|${actionHeader}|3|${ext.join(' ')}`;
    })
    .join('\n');
}
