import { Inject, Injectable } from '@nestjs/common';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  UNIT_OF_WORK_PORT,
  type AuditFactChangeV2,
  type AuditFactV2,
  type OutboxWriterPort,
  type UnitOfWorkPort,
} from '@platform/events';
import {
  applySimpleRulePatch,
  normalizeGrafanaRule,
  serializeAlertRuleDetail,
  serializeAlertRuleSummary,
  type AlertRuleSeverity,
  type AlertRuleState,
  type UpdateAlertRulePatch,
} from '../domain/alert-rule';
import {
  GRAFANA_ALERT_RULES_PORT,
  type GrafanaAlertRulesPort,
} from './grafana-alert-rules.port';
import {
  MONITORING_CLOCK,
  MONITORING_ID_GENERATOR,
} from './monitoring-alert-store.token';

export interface AlertRuleActor {
  readonly id: string;
  readonly type: 'human' | 'service';
  readonly context?: Readonly<Record<string, string>>;
}

export interface ListAlertRulesFilter {
  readonly cursor?: string;
  readonly pageSize: number;
  readonly state?: AlertRuleState;
  readonly severity?: AlertRuleSeverity;
  readonly search?: string;
}

@Injectable()
export class AlertRulesUseCases {
  private lastAuditSequence = 0;

  constructor(
    @Inject(GRAFANA_ALERT_RULES_PORT)
    private readonly grafana: GrafanaAlertRulesPort,
    @Inject(UNIT_OF_WORK_PORT)
    private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT)
    private readonly outbox: OutboxWriterPort,
    @Inject(MONITORING_CLOCK)
    private readonly now: () => Date,
    @Inject(MONITORING_ID_GENERATOR)
    private readonly generateId: () => string,
  ) {}

  async list(filter: ListAlertRulesFilter) {
    const all = await this.grafana.listRules();
    const searchLower = filter.search?.trim().toLowerCase();

    const filtered = all
      .filter((r) => (filter.state ? r.state === filter.state : true))
      .filter((r) => (filter.severity ? r.severity === filter.severity : true))
      .filter((r) => {
        if (!searchLower) {
          return true;
        }
        return (
          r.title.toLowerCase().includes(searchLower) ||
          r.ruleUid.toLowerCase().includes(searchLower) ||
          (r.summary?.toLowerCase().includes(searchLower) ?? false)
        );
      })
      .sort((a, b) => a.ruleUid.localeCompare(b.ruleUid));

    const startIndex = filter.cursor
      ? Math.max(
          0,
          filtered.findIndex((r) => r.ruleUid > filter.cursor!),
        )
      : 0;
    const hasMatchesAfterCursor =
      !filter.cursor || filtered.some((r) => r.ruleUid > filter.cursor!);
    const pageSlice = hasMatchesAfterCursor
      ? filtered.slice(startIndex, startIndex + filter.pageSize + 1)
      : [];

    const hasMore = pageSlice.length > filter.pageSize;
    const items = (
      hasMore ? pageSlice.slice(0, filter.pageSize) : pageSlice
    ).map(serializeAlertRuleSummary);
    const nextCursor =
      hasMore && items.length > 0 ? items[items.length - 1].rule_uid : null;

    return { items, nextCursor };
  }

  async getByUid(ruleUid: string) {
    const rule = await this.grafana.getRule(ruleUid);
    return serializeAlertRuleDetail(rule);
  }

  async update(
    ruleUid: string,
    patch: UpdateAlertRulePatch,
    actor: AlertRuleActor,
  ) {
    const changes: AuditFactChangeV2[] = [];
    const updated = await this.grafana.updateRule(
      ruleUid,
      (raw, grafanaUrl) => {
        const before = normalizeGrafanaRule(raw, grafanaUrl);
        const nextRaw = applySimpleRulePatch(raw, patch, grafanaUrl);
        const after = normalizeGrafanaRule(nextRaw, grafanaUrl);

        if (before.title !== after.title) {
          changes.push({
            field: 'title',
            before: before.title,
            after: after.title,
          });
        }
        if (before.summary !== after.summary) {
          changes.push({
            field: 'summary',
            before: before.summary,
            after: after.summary,
          });
        }
        if (before.forDuration !== after.forDuration) {
          changes.push({
            field: 'for_duration',
            before: before.forDuration,
            after: after.forDuration,
          });
        }
        if (before.severity !== after.severity) {
          changes.push({
            field: 'severity',
            before: before.severity,
            after: after.severity,
          });
        }
        if (before.state !== after.state) {
          changes.push({
            field: 'state',
            before: before.state,
            after: after.state,
          });
        }
        if (
          patch.threshold !== undefined &&
          (before.threshold?.operator !== after.threshold?.operator ||
            before.threshold?.value !== after.threshold?.value)
        ) {
          changes.push({
            field: 'threshold',
            before: before.threshold
              ? `${before.threshold.operator} ${before.threshold.value}`
              : null,
            after: after.threshold
              ? `${after.threshold.operator} ${after.threshold.value}`
              : null,
          });
        }
        return nextRaw;
      },
    );

    if (changes.length > 0) {
      await this.appendAudit(
        updated.ruleUid,
        actor,
        'monitoring.alert_rule.updated',
        changes,
      );
    }

    return serializeAlertRuleDetail(updated);
  }

  async pause(ruleUid: string, actor: AlertRuleActor) {
    let beforeState: AlertRuleState | null = null;
    const updated = await this.grafana.updateRule(
      ruleUid,
      (raw, grafanaUrl) => {
        beforeState = normalizeGrafanaRule(raw, grafanaUrl).state;
        return applySimpleRulePatch(raw, { state: 'PAUSED' }, grafanaUrl);
      },
    );
    if (beforeState !== 'PAUSED') {
      await this.appendAudit(
        updated.ruleUid,
        actor,
        'monitoring.alert_rule.paused',
        [{ field: 'state', before: beforeState, after: 'PAUSED' }],
      );
    }
    return serializeAlertRuleDetail(updated);
  }

  async resume(ruleUid: string, actor: AlertRuleActor) {
    let beforeState: AlertRuleState | null = null;
    const updated = await this.grafana.updateRule(
      ruleUid,
      (raw, grafanaUrl) => {
        beforeState = normalizeGrafanaRule(raw, grafanaUrl).state;
        return applySimpleRulePatch(raw, { state: 'ACTIVE' }, grafanaUrl);
      },
    );
    if (beforeState !== 'ACTIVE') {
      await this.appendAudit(
        updated.ruleUid,
        actor,
        'monitoring.alert_rule.resumed',
        [{ field: 'state', before: beforeState, after: 'ACTIVE' }],
      );
    }
    return serializeAlertRuleDetail(updated);
  }

  private async appendAudit(
    ruleUid: string,
    actor: AlertRuleActor,
    action: string,
    changes: readonly AuditFactChangeV2[],
  ): Promise<void> {
    const currentNow = this.now();
    const sequence = Math.max(
      this.lastAuditSequence + 1,
      Math.floor(currentNow.getTime()),
    );
    this.lastAuditSequence = sequence;

    const fact: AuditFactV2 = {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: 'monitoring',
      occurred_at: currentNow.toISOString(),
      resource: {
        type: 'monitoring.alert_rule',
        id: ruleUid,
        sequence,
      },
      payload: {
        actor: { type: actor.type, id: actor.id },
        action,
        changes: [...changes],
      },
      context: actor.context ?? {},
    };
    await this.unitOfWork.run(async (context) => {
      await this.outbox.append(fact, context);
    });
  }
}
