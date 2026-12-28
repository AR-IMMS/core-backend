export type AlertRuleState = 'ACTIVE' | 'PAUSED';
export type AlertRuleEditability = 'FULL_SIMPLE' | 'METADATA_ONLY';
export type AlertRuleSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type AlertRuleThresholdOperator = 'gt' | 'lt' | 'gte' | 'lte';

export interface AlertRuleThreshold {
  readonly operator: AlertRuleThresholdOperator;
  readonly value: number;
}

export interface AlertRuleRecord {
  readonly ruleUid: string;
  readonly title: string;
  readonly folderUid: string;
  readonly ruleGroup: string;
  readonly state: AlertRuleState;
  readonly severity: AlertRuleSeverity | null;
  readonly signalClass: string | null;
  readonly forDuration: string;
  readonly summary: string | null;
  readonly editability: AlertRuleEditability;
  readonly threshold: AlertRuleThreshold | null;
  readonly noDataState: string;
  readonly execErrState: string;
  readonly querySummary: string | null;
  readonly grafanaUrl: string;
  readonly updatedAtUtc: string | null;
}

export interface UpdateAlertRulePatch {
  readonly title?: string;
  readonly summary?: string | null;
  readonly forDuration?: string;
  readonly severity?: AlertRuleSeverity;
  readonly state?: AlertRuleState;
  readonly threshold?: AlertRuleThreshold;
}

export interface GrafanaProvisionedRuleRaw {
  readonly uid: string;
  readonly title: string;
  readonly folderUID?: string;
  readonly ruleGroup?: string;
  readonly condition?: string;
  readonly for?: string;
  readonly noDataState?: string;
  readonly execErrState?: string;
  readonly isPaused?: boolean;
  readonly updated?: string;
  readonly labels?: Readonly<Record<string, string>>;
  readonly annotations?: Readonly<Record<string, string>>;
  readonly data?: readonly Record<string, unknown>[];
  readonly [key: string]: unknown;
}

export class AlertRuleNotFoundError extends Error {
  constructor(readonly ruleUid: string) {
    super(`Grafana alert rule "${ruleUid}" was not found`);
    this.name = 'AlertRuleNotFoundError';
  }
}

export class AlertRuleThresholdNotEditableError extends Error {
  constructor(
    readonly ruleUid: string,
    readonly grafanaUrl: string,
  ) {
    super(
      `Alert rule "${ruleUid}" uses a complex query or condition; edit its threshold directly in Grafana`,
    );
    this.name = 'AlertRuleThresholdNotEditableError';
  }
}

export class GrafanaUpstreamUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GrafanaUpstreamUnavailableError';
  }
}

const VALID_SEVERITIES = new Set<AlertRuleSeverity>([
  'critical',
  'high',
  'medium',
  'low',
  'info',
]);

const VALID_OPERATORS = new Set<AlertRuleThresholdOperator>([
  'gt',
  'lt',
  'gte',
  'lte',
]);

interface SimpleThresholdLocation {
  readonly dataIndex: number;
  readonly threshold: AlertRuleThreshold;
}

function locateSimpleThreshold(
  data: readonly Record<string, unknown>[] | undefined,
  condition?: string,
): SimpleThresholdLocation | null {
  if (!data || data.length === 0) {
    return null;
  }

  const thresholdNodes: {
    index: number;
    refId: string | null;
    model: Record<string, unknown>;
  }[] = [];
  for (const [i, entry] of data.entries()) {
    const model =
      entry && typeof entry.model === 'object' && entry.model !== null
        ? (entry.model as Record<string, unknown>)
        : null;
    if (model && model.type === 'threshold') {
      const refId =
        typeof entry.refId === 'string'
          ? entry.refId
          : typeof model.refId === 'string'
            ? model.refId
            : null;
      thresholdNodes.push({ index: i, refId, model });
    }
  }

  if (thresholdNodes.length !== 1) {
    return null;
  }

  const target = thresholdNodes[0];
  const expectedCondition = condition?.trim();
  if (expectedCondition && target.refId !== expectedCondition) {
    return null;
  }
  const conditions = target.model.conditions;
  if (!Array.isArray(conditions) || conditions.length !== 1) {
    return null;
  }

  const cond = conditions[0] as Record<string, unknown> | undefined;
  const evaluator =
    cond && typeof cond.evaluator === 'object' && cond.evaluator !== null
      ? (cond.evaluator as Record<string, unknown>)
      : null;
  if (!evaluator) {
    return null;
  }

  const op = evaluator.type;
  const params = evaluator.params;
  if (
    typeof op !== 'string' ||
    !VALID_OPERATORS.has(op as AlertRuleThresholdOperator) ||
    !Array.isArray(params) ||
    params.length !== 1 ||
    typeof params[0] !== 'number' ||
    !Number.isFinite(params[0])
  ) {
    return null;
  }

  return {
    dataIndex: target.index,
    threshold: {
      operator: op as AlertRuleThresholdOperator,
      value: params[0],
    },
  };
}

function extractQuerySummary(
  data: readonly Record<string, unknown>[] | undefined,
): string | null {
  if (!data) {
    return null;
  }
  for (const item of data) {
    if (!item || item.datasourceUid === '__expr__') {
      continue;
    }
    const model =
      typeof item.model === 'object' && item.model !== null
        ? (item.model as Record<string, unknown>)
        : null;
    if (!model) {
      continue;
    }
    const raw =
      typeof model.expr === 'string'
        ? model.expr
        : typeof model.query === 'string'
          ? model.query
          : null;
    if (raw && raw.trim().length > 0) {
      return raw.trim().slice(0, 500);
    }
  }
  return null;
}

function normalizeIsoUtc(raw: string | undefined): string | null {
  if (!raw || !raw.trim()) {
    return null;
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function normalizeGrafanaRule(
  raw: GrafanaProvisionedRuleRaw,
  grafanaUrl: string,
): AlertRuleRecord {
  const labels = raw.labels ?? {};
  const annotations = raw.annotations ?? {};
  const rawSeverity = labels.severity?.trim().toLowerCase();
  const severity =
    rawSeverity && VALID_SEVERITIES.has(rawSeverity as AlertRuleSeverity)
      ? (rawSeverity as AlertRuleSeverity)
      : null;

  const thresholdLoc = locateSimpleThreshold(raw.data, raw.condition);

  return {
    ruleUid: raw.uid,
    title: raw.title,
    folderUid: raw.folderUID ?? 'default',
    ruleGroup: raw.ruleGroup ?? 'default',
    state: raw.isPaused ? 'PAUSED' : 'ACTIVE',
    severity,
    signalClass: labels.signal_class?.trim() || null,
    forDuration: raw.for?.trim() || '0s',
    summary: annotations.summary?.trim() || null,
    editability: thresholdLoc ? 'FULL_SIMPLE' : 'METADATA_ONLY',
    threshold: thresholdLoc ? thresholdLoc.threshold : null,
    noDataState: raw.noDataState?.trim() || 'NoData',
    execErrState: raw.execErrState?.trim() || 'Error',
    querySummary: extractQuerySummary(raw.data),
    grafanaUrl,
    updatedAtUtc: normalizeIsoUtc(raw.updated),
  };
}

export function applySimpleRulePatch(
  raw: GrafanaProvisionedRuleRaw,
  patch: UpdateAlertRulePatch,
  grafanaUrl: string,
): GrafanaProvisionedRuleRaw {
  const nextLabels: Record<string, string> = { ...(raw.labels ?? {}) };
  if (patch.severity !== undefined) {
    nextLabels.severity = patch.severity;
  }

  const nextAnnotations: Record<string, string> = {
    ...(raw.annotations ?? {}),
  };
  if (patch.summary !== undefined) {
    const trimmed = patch.summary === null ? '' : patch.summary.trim();
    if (trimmed === '') {
      delete nextAnnotations.summary;
    } else {
      nextAnnotations.summary = trimmed;
    }
  }

  let nextData = raw.data;
  if (patch.threshold !== undefined) {
    const loc = locateSimpleThreshold(raw.data, raw.condition);
    if (!loc || !raw.data) {
      throw new AlertRuleThresholdNotEditableError(raw.uid, grafanaUrl);
    }
    nextData = raw.data.map((entry, idx): Record<string, unknown> => {
      if (idx !== loc.dataIndex) {
        return entry;
      }
      const model = entry.model as Record<string, unknown>;
      const conditions = model.conditions as Record<string, unknown>[];
      const updatedCondition: Record<string, unknown> = {
        ...conditions[0],
        evaluator: {
          type: patch.threshold!.operator,
          params: [patch.threshold!.value],
        },
      };
      return {
        ...entry,
        model: {
          ...model,
          conditions: [updatedCondition],
        },
      };
    });
  }

  return {
    ...raw,
    title: patch.title ?? raw.title,
    for: patch.forDuration ?? raw.for,
    isPaused:
      patch.state !== undefined ? patch.state === 'PAUSED' : raw.isPaused,
    labels: nextLabels,
    annotations: nextAnnotations,
    data: nextData,
  };
}

export function serializeAlertRuleSummary(record: AlertRuleRecord) {
  return {
    rule_uid: record.ruleUid,
    title: record.title,
    folder_uid: record.folderUid,
    rule_group: record.ruleGroup,
    state: record.state,
    severity: record.severity,
    signal_class: record.signalClass,
    for_duration: record.forDuration,
    summary: record.summary,
    editability: record.editability,
    threshold: record.threshold,
    grafana_url: record.grafanaUrl,
    updated_at_utc: record.updatedAtUtc,
  };
}

export function serializeAlertRuleDetail(record: AlertRuleRecord) {
  return {
    ...serializeAlertRuleSummary(record),
    no_data_state: record.noDataState,
    exec_err_state: record.execErrState,
    query_summary: record.querySummary,
  };
}
