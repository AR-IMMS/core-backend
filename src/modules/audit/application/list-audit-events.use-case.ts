import type { AuditRecordQueryStorePort } from './ports/audit-record-query-store.port';
import type {
  AuditEventListQuery,
  AuditEventPage,
  AuditRecordView,
} from '../domain/audit-query';
import {
  verifyAuditHashChain,
  type AuditHashChainVerificationResult,
} from '../domain/audit-hash-chain';

/** Lists append-only Audit records using strict filters and an opaque cursor. */
export class ListAuditEventsUseCase {
  constructor(private readonly auditRecords: AuditRecordQueryStorePort) {}

  execute(query: AuditEventListQuery): Promise<AuditEventPage> {
    return this.auditRecords.list(query);
  }

  async verifyHashChain(
    limit = 5000,
  ): Promise<AuditHashChainVerificationResult> {
    const records: readonly AuditRecordView[] = this.auditRecords
      .listChainedForVerification
      ? await this.auditRecords.listChainedForVerification(limit)
      : (await this.auditRecords.list({ filters: {}, pageSize: 100 })).items;
    return verifyAuditHashChain(records);
  }
}
