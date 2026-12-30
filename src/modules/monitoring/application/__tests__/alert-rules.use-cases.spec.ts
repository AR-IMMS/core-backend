import type {
  AuditFactV2,
  OutboxWriterPort,
  UnitOfWorkPort,
} from '@platform/events';
import {
  normalizeGrafanaRule,
  type GrafanaProvisionedRuleRaw,
} from '../../domain/alert-rule';
import { AlertRulesUseCases } from '../alert-rules.use-cases';
import type { GrafanaAlertRulesPort } from '../grafana-alert-rules.port';

function makeRawRule(
  uid = 'arimms_host_cpu_high',
  isPaused = false,
): GrafanaProvisionedRuleRaw {
  return {
    uid,
    title: 'Host CPU Utilization High',
    folderUID: 'ar-imms-alerts',
    ruleGroup: 'ar-imms-baseline-rules',
    for: '1m',
    noDataState: 'KeepLast',
    execErrState: 'OK',
    isPaused,
    updated: '2026-12-28T10:00:00Z',
    labels: { signal_class: 'metric', severity: 'high' },
    annotations: { summary: 'Host CPU above 85%' },
    data: [
      {
        refId: 'A',
        datasourceUid: 'prometheus',
        model: { expr: 'cpu_usage', refId: 'A' },
      },
      {
        refId: 'C',
        datasourceUid: '__expr__',
        model: {
          type: 'threshold',
          conditions: [{ evaluator: { type: 'gt', params: [0.85] } }],
          refId: 'C',
        },
      },
    ],
  };
}

describe('AlertRulesUseCases', () => {
  it('filters, paginates, updates, pauses, resumes and writes AuditFactV2', async () => {
    const store = new Map<string, GrafanaProvisionedRuleRaw>([
      ['rule-a', makeRawRule('rule-a', false)],
      ['rule-b', makeRawRule('rule-b', true)],
    ]);
    const audits: AuditFactV2[] = [];

    const grafanaPort: GrafanaAlertRulesPort = {
      listRules: () =>
        Promise.resolve(
          [...store.values()].map((r) =>
            normalizeGrafanaRule(r, `http://localhost:13000/alerting/${r.uid}`),
          ),
        ),
      getRule: (uid) => {
        const raw = store.get(uid)!;
        return Promise.resolve(
          normalizeGrafanaRule(raw, `http://localhost:13000/alerting/${uid}`),
        );
      },
      updateRule: (uid, updater) => {
        const raw = store.get(uid)!;
        const url = `http://localhost:13000/alerting/${uid}`;
        const next = updater(raw, url);
        store.set(uid, next);
        return Promise.resolve(normalizeGrafanaRule(next, url));
      },
    };

    const outbox: OutboxWriterPort = {
      append: (event) => {
        audits.push(event as AuditFactV2);
        return Promise.resolve();
      },
    };

    const unitOfWork: UnitOfWorkPort = {
      run: (fn) => fn({} as never),
    };

    const useCases = new AlertRulesUseCases(
      grafanaPort,
      unitOfWork,
      outbox,
      () => new Date('2026-12-28T11:00:00Z'),
      () => 'evt-1',
    );

    const activePage = await useCases.list({
      pageSize: 10,
      state: 'ACTIVE',
    });
    expect(activePage.items).toHaveLength(1);
    expect(activePage.items[0].rule_uid).toBe('rule-a');

    const updated = await useCases.update(
      'rule-a',
      {
        severity: 'critical',
        threshold: { operator: 'gt', value: 0.92 },
      },
      { id: 'usr-1', type: 'human', context: { request_id: 'req-1' } },
    );
    expect(updated.severity).toBe('critical');
    expect(updated.threshold).toEqual({ operator: 'gt', value: 0.92 });
    expect(audits).toHaveLength(1);
    expect(audits[0].payload.action).toBe('monitoring.alert_rule.updated');

    const paused = await useCases.pause('rule-a', {
      id: 'usr-1',
      type: 'human',
    });
    expect(paused.state).toBe('PAUSED');

    const resumed = await useCases.resume('rule-a', {
      id: 'usr-1',
      type: 'human',
    });
    expect(resumed.state).toBe('ACTIVE');

    // Pausing an already-paused rule should not emit a duplicate audit
    await useCases.pause('rule-b', { id: 'usr-1', type: 'human' });

    expect(audits.map((a) => a.payload.action)).toEqual([
      'monitoring.alert_rule.updated',
      'monitoring.alert_rule.paused',
      'monitoring.alert_rule.resumed',
    ]);
    expect(audits[1].resource.sequence).toBeGreaterThan(
      audits[0].resource.sequence,
    );
    expect(audits[2].resource.sequence).toBeGreaterThan(
      audits[1].resource.sequence,
    );
  });
});
