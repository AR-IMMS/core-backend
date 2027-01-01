import type { z } from 'zod';
import { TicketReadError } from '../application/ticket-read.port';
import {
  parseZammadReadConfig,
  type ZammadReadConfig,
} from './zammad-read.config';

export class ZammadTicketApiClient {
  readonly #config: ZammadReadConfig;

  constructor(config: ZammadReadConfig) {
    this.#config = parseZammadReadConfig(config);
  }

  async request<T>(
    path: string,
    schema: z.ZodType<T>,
    method = 'GET',
    body?: object,
    expectedStatus = method === 'POST' ? 201 : 200,
    fromUserId?: number,
  ): Promise<T> {
    try {
      const response = await fetch(`${this.#config.baseUrl}/api/v1/${path}`, {
        method,
        headers: {
          Authorization: `Token token=${this.#config.apiToken}`,
          Accept: 'application/json',
          ...(fromUserId !== undefined ? { From: String(fromUserId) } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(method === 'PUT' || method === 'DELETE' || expectedStatus === 201
            ? { 'X-Zammad-Suppress-Notifications': 'true' }
            : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        redirect: 'error',
      });
      if (response.status !== expectedStatus) {
        await response.body?.cancel();
        if (response.status === 403 && fromUserId !== undefined)
          throw new TicketReadError('UPSTREAM_ACCESS_DENIED');
        throw new TicketReadError('UPSTREAM_UNAVAILABLE');
      }
      if (
        response.headers.get('content-type')?.split(';')[0].trim() !==
        'application/json'
      ) {
        await response.body?.cancel();
        throw new TicketReadError('INVALID_UPSTREAM_RESPONSE');
      }
      const result = schema.safeParse(await response.json());
      if (!result.success)
        throw new TicketReadError('INVALID_UPSTREAM_RESPONSE');
      return result.data;
    } catch (error) {
      if (error instanceof TicketReadError) throw error;
      throw new TicketReadError('UPSTREAM_UNAVAILABLE');
    }
  }
}
