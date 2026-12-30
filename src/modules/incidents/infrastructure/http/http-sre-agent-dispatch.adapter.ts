import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  SreAgentDispatchTerminalError,
  type InvestigationContextPayload,
  type SreAgentDispatchPort,
} from '../../application/investigation-dispatch.port';

@Injectable()
export class HttpSreAgentDispatchAdapter implements SreAgentDispatchPort {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async dispatch(context: InvestigationContextPayload): Promise<void> {
    const baseUrl = this.config.get<string>('SRE_AGENT_BASE_URL')?.trim();
    const token = this.config.get<string>('SRE_AGENT_DISPATCH_TOKEN')?.trim();
    if (!baseUrl || !token) {
      throw new SreAgentDispatchTerminalError(
        'SRE_AGENT_BASE_URL and SRE_AGENT_DISPATCH_TOKEN must be configured',
      );
    }

    const callbackBaseUrl = (
      this.config.get<string>('SRE_AGENT_CALLBACK_BASE_URL') ??
      this.config.get<string>('CORE_CALLBACK_BASE_URL') ??
      this.config.get<string>('CORE_BASE_URL')
    )
      ?.trim()
      .replace(/\/+$/, '');
    const payload: InvestigationContextPayload =
      context.callback_url || !callbackBaseUrl
        ? context
        : {
            ...context,
            callback_url: `${callbackBaseUrl}/api/v1/incidents/${encodeURIComponent(context.incident_id)}/investigations`,
          };

    const url = `${baseUrl.replace(/\/+$/, '')}/v1/investigations`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });

    if (response.status === 200 || response.status === 202) {
      return;
    }

    const detail = await response.text().catch(() => '');
    if (response.status >= 400 && response.status < 500) {
      throw new SreAgentDispatchTerminalError(
        `sre-agent rejected investigation dispatch (${response.status}): ${detail.slice(0, 300)}`,
        'DISPATCH_REJECTED',
      );
    }

    throw new Error(
      `sre-agent dispatch failed (${response.status}): ${detail.slice(0, 300)}`,
    );
  }
}
