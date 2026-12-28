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
    const putPayload: Record<string, unknown> = { ...nextRaw };
    delete putPayload.updated;
    delete putPayload.provenance;

    const saved = await this.requestJson<GrafanaProvisionedRuleRaw>(
      `/api/v1/provisioning/alert-rules/${encodeURIComponent(ruleUid)}`,
      {
        method: 'PUT',
        headers: { 'X-Disable-Provenance': 'true' },
        body: JSON.stringify(putPayload),
        notFoundUid: ruleUid,
      },
    );
    return normalizeGrafanaRule(saved, this.buildGrafanaRuleUrl(saved.uid));
  }

  private fetchRawRule(ruleUid: string): Promise<GrafanaProvisionedRuleRaw> {
    return this.requestJson<GrafanaProvisionedRuleRaw>(
      `/api/v1/provisioning/alert-rules/${encodeURIComponent(ruleUid)}`,
      { method: 'GET', notFoundUid: ruleUid },
    );
  }

  private async requestJson<T>(
    path: string,
    init: {
      readonly method: 'GET' | 'PUT';
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: string;
      readonly notFoundUid?: string;
    },
  ): Promise<T> {
    const baseUrl = this.resolveBaseUrl();
    const authHeader = this.resolveAuthHeader();
    const url = `${baseUrl}${path}`;
    const timeoutMs =
      this.config.get<number>('GRAFANA_REQUEST_TIMEOUT_MS') ?? 10_000;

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
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new GrafanaUpstreamUnavailableError(
        `Grafana request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (response.status === 404) {
      throw new AlertRuleNotFoundError(init.notFoundUid ?? 'unknown');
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
