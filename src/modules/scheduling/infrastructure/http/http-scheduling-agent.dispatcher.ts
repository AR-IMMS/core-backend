import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  SchedulingAgentDispatchTerminalError,
  type SchedulingAgentDispatchPort,
} from '../../application/scheduling-agent-dispatch.port';
import type {
  SchedulingProposalDispatchV1,
  SchedulingScanDispatchV1,
} from '../../contracts';

@Injectable()
export class HttpSchedulingAgentDispatcher implements SchedulingAgentDispatchPort {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async dispatchProposal(payload: SchedulingProposalDispatchV1): Promise<void> {
    await this.postJson('/v1/scheduling/propose', payload);
  }

  async dispatchScan(payload: SchedulingScanDispatchV1): Promise<void> {
    await this.postJson('/v1/scheduling/scan', payload);
  }

  private async postJson(path: string, body: unknown): Promise<void> {
    const baseUrl =
      this.config.get<string>('SCHEDULING_AGENT_URL') ??
      this.config.get<string>('MONITORING_SRE_AGENT_URL') ??
      this.config.get<string>('SRE_AGENT_BASE_URL');
    const token =
      this.config.get<string>('SCHEDULING_AGENT_TOKEN') ??
      this.config.get<string>('SRE_AGENT_DISPATCH_TOKEN') ??
      this.config.get<string>('MONITORING_SRE_AGENT_TOKEN');

    if (!baseUrl || !token) {
      throw new SchedulingAgentDispatchTerminalError(
        'Scheduling Agent URL or bearer token is not configured (fail-closed)',
      );
    }

    const url = `${baseUrl.replace(/\/+$/, '')}${path}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });

    if (response.status >= 400 && response.status < 500) {
      throw new SchedulingAgentDispatchTerminalError(
        `Scheduling Agent rejected dispatch with HTTP ${response.status}`,
      );
    }
    if (!response.ok) {
      throw new Error(
        `Scheduling Agent transient error: HTTP ${response.status}`,
      );
    }
  }
}
