import type {
  AlertRuleRecord,
  GrafanaProvisionedRuleRaw,
} from '../domain/alert-rule';

export const GRAFANA_ALERT_RULES_PORT = Symbol('GRAFANA_ALERT_RULES_PORT');

export interface GrafanaAlertRulesPort {
  listRules(): Promise<readonly AlertRuleRecord[]>;
  getRule(ruleUid: string): Promise<AlertRuleRecord>;
  updateRule(
    ruleUid: string,
    updater: (
      raw: GrafanaProvisionedRuleRaw,
      grafanaUrl: string,
    ) => GrafanaProvisionedRuleRaw,
  ): Promise<AlertRuleRecord>;
}
