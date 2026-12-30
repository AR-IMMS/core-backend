import {
  AlertRuleThresholdNotEditableError,
  applySimpleRulePatch,
  normalizeGrafanaRule,
  type GrafanaProvisionedRuleRaw,
} from '../alert-rule';

function makeSimpleRule(
  overrides: Partial<GrafanaProvisionedRuleRaw> = {},
): GrafanaProvisionedRuleRaw {
  return {
    uid: 'arimms_host_cpu_high',
    title: 'Host CPU Utilization High',
    folderUID: 'ar-imms-alerts',
    ruleGroup: 'ar-imms-baseline-rules',
    condition: 'C',
    for: '1m',
    noDataState: 'KeepLast',
    execErrState: 'OK',
    isPaused: false,
    updated: '2026-12-28T10:00:00Z',
    labels: {
      signal_class: 'metric',
      severity: 'high',
      custom_tag: 'keep-me',
    },
    annotations: {
      summary: 'Host CPU above 85%',
      runbook_url: 'https://wiki.local/cpu',
    },
    data: [
      {
        refId: 'A',
        datasourceUid: 'prometheus',
        model: {
          expr: '1 - avg(rate(system_cpu_time_seconds_total[2m]))',
          refId: 'A',
        },
      },
      {
        refId: 'B',
        datasourceUid: '__expr__',
        model: { type: 'reduce', expression: 'A', reducer: 'last', refId: 'B' },
      },
      {
        refId: 'C',
        datasourceUid: '__expr__',
        model: {
          type: 'threshold',
          expression: 'B',
          conditions: [{ evaluator: { type: 'gt', params: [0.85] } }],
          refId: 'C',
        },
      },
    ],
    ...overrides,
  };
}

describe('alert-rule domain', () => {
  it('normalizes a simple 1-threshold rule as FULL_SIMPLE', () => {
    const record = normalizeGrafanaRule(
      makeSimpleRule(),
      'http://localhost:13000/alerting/grafana/arimms_host_cpu_high/view',
    );

    expect(record).toEqual({
      ruleUid: 'arimms_host_cpu_high',
      title: 'Host CPU Utilization High',
      folderUid: 'ar-imms-alerts',
      ruleGroup: 'ar-imms-baseline-rules',
      state: 'ACTIVE',
      severity: 'high',
      signalClass: 'metric',
      forDuration: '1m',
      summary: 'Host CPU above 85%',
      editability: 'FULL_SIMPLE',
      threshold: { operator: 'gt', value: 0.85 },
      noDataState: 'KeepLast',
      execErrState: 'OK',
      querySummary: '1 - avg(rate(system_cpu_time_seconds_total[2m]))',
      grafanaUrl:
        'http://localhost:13000/alerting/grafana/arimms_host_cpu_high/view',
      updatedAtUtc: '2026-12-28T10:00:00.000Z',
    });
  });

  it('marks complex math-only rules as METADATA_ONLY with null threshold', () => {
    const complexRule = makeSimpleRule({
      data: [
        {
          refId: 'A',
          datasourceUid: 'prometheus',
          model: { expr: 'up == 0', refId: 'A' },
        },
        {
          refId: 'B',
          datasourceUid: '__expr__',
          model: { type: 'math', expression: '$A > 0 && $A < 5', refId: 'B' },
        },
      ],
    });

    const record = normalizeGrafanaRule(
      complexRule,
      'http://localhost:13000/alerting/grafana/arimms_host_cpu_high/view',
    );

    expect(record.editability).toBe('METADATA_ONLY');
    expect(record.threshold).toBeNull();
  });

  it('applies simple patches while preserving unknown Grafana fields and PromQL', () => {
    const raw = makeSimpleRule();
    const updated = applySimpleRulePatch(
      raw,
      {
        title: 'Host CPU Critical',
        forDuration: '2m',
        severity: 'critical',
        state: 'PAUSED',
        summary: 'Updated summary',
        threshold: { operator: 'gte', value: 0.9 },
      },
      'http://localhost:13000/alerting/grafana/arimms_host_cpu_high/view',
    );

    expect(updated.title).toBe('Host CPU Critical');
    expect(updated.for).toBe('2m');
    expect(updated.isPaused).toBe(true);
    expect(updated.labels).toEqual({
      signal_class: 'metric',
      severity: 'critical',
      custom_tag: 'keep-me',
    });
    expect(updated.annotations).toEqual({
      summary: 'Updated summary',
      runbook_url: 'https://wiki.local/cpu',
    });
    expect((updated.data![0].model as Record<string, unknown>).expr).toBe(
      '1 - avg(rate(system_cpu_time_seconds_total[2m]))',
    );
    expect(
      (
        (updated.data![2].model as Record<string, unknown>)
          .conditions as Record<string, unknown>[]
      )[0].evaluator,
    ).toEqual({ type: 'gte', params: [0.9] });
  });

  it('rejects threshold edits on METADATA_ONLY rules', () => {
    const complexRule = makeSimpleRule({
      data: [
        {
          refId: 'A',
          datasourceUid: 'prometheus',
          model: { expr: 'up == 0', refId: 'A' },
        },
      ],
    });

    expect(() =>
      applySimpleRulePatch(
        complexRule,
        { threshold: { operator: 'gt', value: 0.5 } },
        'http://localhost:13000/alerting/grafana/arimms_host_cpu_high/view',
      ),
    ).toThrow(AlertRuleThresholdNotEditableError);
  });

  it('marks rule as METADATA_ONLY when condition points to a non-threshold node', () => {
    const mismatchedCondition = makeSimpleRule({ condition: 'B' });
    const record = normalizeGrafanaRule(
      mismatchedCondition,
      'http://localhost:13000/alerting/grafana/arimms_host_cpu_high/view',
    );
    expect(record.editability).toBe('METADATA_ONLY');
    expect(record.threshold).toBeNull();
  });

  it('deletes annotations.summary when patched with whitespace-only string', () => {
    const updated = applySimpleRulePatch(
      makeSimpleRule(),
      { summary: '   ' },
      'http://localhost:13000/alerting/grafana/arimms_host_cpu_high/view',
    );
    expect(updated.annotations?.summary).toBeUndefined();
  });
});
