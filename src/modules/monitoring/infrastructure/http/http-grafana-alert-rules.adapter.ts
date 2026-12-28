import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AlertRuleNotFoundError,
  GrafanaUpstreamUnavailableError,
  normalizeGrafanaRule,
  type AlertRuleRecord,
  type GrafanaProvisionedRuleRaw,
} from '../../domain/alert-rule';
import type { GrafanaAlertRulesPort } from '../../application/grafana-alert-rules.port';

@Injectable()
export class HttpGrafanaAlertRulesAdapter implements GrafanaAlertRulesPort {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async listRules(): Promise<readonly AlertRuleRecord[]> {
    const rawRules = await this.requestJson<GrafanaProvisionedRuleRaw[]>(
      '/api/v1/provisioning/alert-rules',
      { method: 'GET' },
    );
    return rawRules.map((raw) =>
      normalizeGrafanaRule(raw, this.buildGrafanaRuleUrl(raw.uid)),
    );
  }

  async getRule(ruleUid: string): Promise<AlertRuleRecord> {
    const raw = await this.fetchRawRule(ruleUid);
    return normalizeGrafanaRule(raw, this.buildGrafanaRuleUrl(raw.uid));
  }

  async updateRule(
    ruleUid: string,
    updater: (
      raw: GrafanaProvisionedRuleRaw,
      grafanaUrl: string,
    ) => GrafanaProvisionedRuleRaw,
  ): Promise<AlertRuleRecord> {
    const current = await this.fetchRawRule(ruleUid);
    const grafanaUrl = this.buildGrafanaRuleUrl(current.uid);
    const nextRaw = updater(current, grafanaUrl);

    const saved = await this.requestJson<GrafanaProvisionedRuleRaw>(
      `/api/v1/provisioning/alert-rules/${encodeURIComponent(ruleUid)}`,
      {
        method: 'PUT',
        headers: { 'X-Disable-Provenance': 'true' },
        body: JSON.stringify(nextRaw),
      },
    );
    return normalizeGrafanaRule(saved, this.buildGrafanaRuleUrl(saved.uid));
  }

  private async fetchRawRule(
    ruleUid: string,
  ): Promise<GrafanaProvisionedRuleRaw> {
    try {
      return await this.requestJson<GrafanaProvisionedRuleRaw>(
        `/api/v1/provisioning/alert-rules/${encodeURIComponent(ruleUid)}`,
        { method: 'GET' },
      );
    } catch (error) {
      if (error instanceof AlertRuleNotFoundError) {
        throw error;
      }
      throw error;
    }
  }

  private async requestJson<T>(
    path: string,
    init: {
      readonly method: 'GET' | 'PUT';
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: string;
    },
  ): Promise<T> {
    const baseUrl = this.resolveBaseUrl();
    const authHeader = this.resolveAuthHeader();
    const url = `${baseUrl}${path}`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: init.method,
        headers: {
          Accept: 'application/json',
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          Authorization: authHeader,
          ...(init.headers ?? {}),
        },
        body: init.body,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new GrafanaUpstreamUnavailableError(
        `Grafana request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (response.status === 404) {
      const uid = path.split('/').pop() ?? 'unknown';
      throw new AlertRuleNotFoundError(decodeURIComponent(uid));
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new GrafanaUpstreamUnavailableError(
        `Grafana Provisioning API error (${response.status}): ${detail.slice(0, 300)}`,
      );
    }

    return (await response.json()) as T;
  }

  private resolveBaseUrl(): string {
    const raw =
      this.config.get<string>('GRAFANA_BASE_URL')?.trim() ||
      'http://grafana:3000';
    return raw.replace(/\/+$/, '');
  }

  private resolveAuthHeader(): string {
    const token = this.config.get<string>('GRAFANA_API_TOKEN')?.trim();
    if (token) {
      return `Bearer ${token}`;
    }
    const user =
      this.config.get<string>('GRAFANA_ADMIN_USER')?.trim() || 'admin';
    const password =
      this.config.get<string>('GRAFANA_ADMIN_PASSWORD')?.trim() || '';
    if (!password) {
      throw new GrafanaUpstreamUnavailableError(
        'GRAFANA_API_TOKEN or GRAFANA_ADMIN_PASSWORD must be configured',
      );
    }
    const encoded = Buffer.from(`${user}:${password}`, 'utf-8').toString(
      'base64',
    );
    return `Basic ${encoded}`;
  }

  private buildGrafanaRuleUrl(ruleUid: string): string {
    const publicBase = (
      this.config.get<string>('GRAFANA_PUBLIC_BASE_URL')?.trim() ||
      'http://localhost:13000'
    ).replace(/\/+$/, '');
    return `${publicBase}/alerting/grafana/${encodeURIComponent(ruleUid)}/view`;
  }
}
