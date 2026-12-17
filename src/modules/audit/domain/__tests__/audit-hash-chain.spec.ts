import {
  GENESIS_AUDIT_HASH,
  computeAuditEntryHash,
  formatAuditRecordsAsCef,
  formatAuditRecordsAsNdjson,
  verifyAuditHashChain,
} from '../audit-hash-chain';
import type { AuditRecord } from '../audit-record';

function buildRecord(eventId: string, action: string): AuditRecord {
  return {
    eventId,
    eventType: 'audit.fact',
    eventVersion: 2,
    producer: 'agent-management',
    actor: { type: 'user', id: 'admin-1' },
    action,
    resource: { type: 'fleet.policy', id: 'pol-1' },
    occurredAt: new Date('2026-12-17T10:00:00.000Z'),
    context: { request_id: 'req-1' },
    changes: [],
  };
}

describe('audit-hash-chain', () => {
  it('verifies a valid sequential SHA-256 chain and detects tampering', () => {
    const r1Base = buildRecord('evt-1', 'fleet.policy.created');
    const h1 = computeAuditEntryHash(r1Base, 1, GENESIS_AUDIT_HASH);
    const r1: AuditRecord = {
      ...r1Base,
      chainSeq: 1,
      prevHash: GENESIS_AUDIT_HASH,
      entryHash: h1,
    };

    const r2Base = buildRecord('evt-2', 'fleet.policy.updated');
    const h2 = computeAuditEntryHash(r2Base, 2, h1);
    const r2: AuditRecord = {
      ...r2Base,
      chainSeq: 2,
      prevHash: h1,
      entryHash: h2,
    };

    expect(verifyAuditHashChain([r2, r1])).toEqual({
      valid: true,
      checked_count: 2,
      latest_seq: 2,
      latest_hash: h2,
    });

    const tampered: AuditRecord = {
      ...r2,
      action: 'fleet.policy.deleted',
    };
    expect(verifyAuditHashChain([r1, tampered])).toEqual({
      valid: false,
      checked_count: 1,
      broken_at_seq: 2,
      broken_event_id: 'evt-2',
    });
  });

  it('formats records cleanly in NDJSON and CEF formats', () => {
    const r1Base = buildRecord('evt-1', 'fleet.policy.created');
    const r1: AuditRecord & { recordedAt: Date } = {
      ...r1Base,
      chainSeq: 1,
      prevHash: GENESIS_AUDIT_HASH,
      entryHash: computeAuditEntryHash(r1Base, 1, GENESIS_AUDIT_HASH),
      recordedAt: new Date('2026-12-17T10:00:01.000Z'),
    };
    const ndjson = formatAuditRecordsAsNdjson([r1]);
    expect(JSON.parse(ndjson)).toMatchObject({
      event_id: 'evt-1',
      chain_seq: 1,
      entry_hash: r1.entryHash,
    });

    const cef = formatAuditRecordsAsCef([r1]);
    expect(cef).toContain(
      'CEF:0|AR-IMMS|ControlPlane|0.2|fleet.policy.created|',
    );
    expect(cef).toContain('externalId=evt-1');
    expect(cef).toContain(`cs4=${r1.entryHash}`);
  });
});
