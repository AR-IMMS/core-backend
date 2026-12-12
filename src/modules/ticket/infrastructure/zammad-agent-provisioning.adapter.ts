import z from 'zod';
import {
  ZammadAgentProvisioningError,
  type EnsureZammadAgentInput,
  type EnsureZammadAgentResult,
  type ZammadAgentProvisioningPort,
} from '../application/zammad-agent-provisioning.port';
import {
  parseZammadReadConfig,
  type ZammadReadConfig,
} from './zammad-read.config';
import type { ZammadUserAccessPolicy } from './zammad-user-access.adapter';

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const groupAccessMap = z.record(
  z.string().regex(/^[1-9][0-9]*$/),
  z.array(z.enum(['read', 'create', 'change', 'overview', 'full'])),
);

const zammadUserSchema = z.object({
  id,
  email: z.string().nullable().optional(),
  login: z.string().nullable().optional(),
  active: z.boolean(),
  role_ids: z.array(id).optional().default([]),
  group_ids: groupAccessMap.optional().default({}),
});

const roleSchema = z.object({
  id,
  name: z.string(),
});

const policySchema = z.object({
  serviceUserId: id,
  excludedHumanUserIds: z.array(id).min(1),
});

type ZammadUserRecord = z.infer<typeof zammadUserSchema>;

/** Idempotent Zammad Agent lifecycle adapter reusing verified Ticket config. */
export class ZammadAgentProvisioningAdapter implements ZammadAgentProvisioningPort {
  readonly #config: ZammadReadConfig;
  readonly #groupId: number;
  readonly #groupKey: string;
  readonly #excluded: ReadonlySet<number>;
  #agentRoleId: number | null = null;

  constructor(config: ZammadReadConfig, policy: ZammadUserAccessPolicy) {
    this.#config = parseZammadReadConfig(config);
    const parsed = policySchema.safeParse(policy);
    if (!parsed.success) {
      throw new Error('Invalid external user access configuration');
    }
    this.#groupId = this.#config.expectedGroupId;
    this.#groupKey = String(this.#groupId);
    this.#excluded = new Set([
      ...parsed.data.excludedHumanUserIds,
      parsed.data.serviceUserId,
    ]);
  }

  async ensureEligibleAgent(
    input: EnsureZammadAgentInput,
  ): Promise<EnsureZammadAgentResult> {
    const email = input.email.trim().toLowerCase();
    const username = input.username.trim();
    if (!email || !username) {
      throw new ZammadAgentProvisioningError('INVALID_INPUT');
    }

    const existing = await this.findByEmail(email);
    if (existing) {
      await this.ensureUserEligible(existing);
      return { zammadUserId: existing.id, created: false };
    }

    const { firstname, lastname } = splitName(input.displayName, username);
    const payload = {
      firstname,
      lastname,
      email,
      active: true,
      roles: ['Agent'],
      group_ids: { [this.#groupKey]: ['full'] },
    };

    const created = await this.createUserOrRetryOnConflict(payload, email);
    return created;
  }

  async revokeGroupAccess(zammadUserId: number): Promise<void> {
    if (!Number.isSafeInteger(zammadUserId) || zammadUserId <= 0) {
      throw new ZammadAgentProvisioningError('INVALID_INPUT');
    }
    if (this.#excluded.has(zammadUserId)) {
      return;
    }

    const user = await this.getUser(zammadUserId);
    if (!user) return;
    if (!(this.#groupKey in user.group_ids)) return;

    const nextGroupIds = { ...user.group_ids };
    delete nextGroupIds[this.#groupKey];
    await this.request(`users/${zammadUserId}`, zammadUserSchema, 'PUT', {
      group_ids: nextGroupIds,
    });
  }

  private async ensureUserEligible(user: ZammadUserRecord): Promise<void> {
    if (this.#excluded.has(user.id)) {
      throw new ZammadAgentProvisioningError('EXCLUDED_USER');
    }
    const agentRoleId = await this.resolveAgentRoleId();
    const hasAgentRole = user.role_ids.includes(agentRoleId);
    const hasFullGroup =
      user.group_ids[this.#groupKey]?.includes('full') === true;

    if (user.active && hasAgentRole && hasFullGroup) {
      return;
    }

    const roleIds = hasAgentRole
      ? user.role_ids
      : [...user.role_ids, agentRoleId];
    await this.request(`users/${user.id}`, zammadUserSchema, 'PUT', {
      active: true,
      role_ids: roleIds,
      group_ids: {
        ...user.group_ids,
        [this.#groupKey]: ['full'],
      },
    });
  }

  private async createUserOrRetryOnConflict(
    payload: Record<string, unknown>,
    email: string,
  ): Promise<EnsureZammadAgentResult> {
    const response = await this.rawFetch('users', 'POST', payload);
    if (response.status === 201 || response.status === 200) {
      const parsed = await this.parseJson(response, zammadUserSchema);
      return { zammadUserId: parsed.id, created: true };
    }
    await response.body?.cancel();
    if (response.status === 422) {
      const concurrent = await this.findByEmail(email);
      if (concurrent) {
        await this.ensureUserEligible(concurrent);
        return { zammadUserId: concurrent.id, created: false };
      }
    }
    throw new ZammadAgentProvisioningError('UPSTREAM_UNAVAILABLE');
  }

  private async findByEmail(email: string): Promise<ZammadUserRecord | null> {
    const rows = await this.request(
      `users/search?query=${encodeURIComponent(email)}`,
      z.array(zammadUserSchema),
      'GET',
    );
    return (
      rows.find(
        (candidate) => candidate.email?.trim().toLowerCase() === email,
      ) ?? null
    );
  }

  private async getUser(userId: number): Promise<ZammadUserRecord | null> {
    const response = await this.rawFetch(`users/${userId}`, 'GET');
    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new ZammadAgentProvisioningError('UPSTREAM_UNAVAILABLE');
    }
    return this.parseJson(response, zammadUserSchema);
  }

  private async resolveAgentRoleId(): Promise<number> {
    if (this.#agentRoleId !== null) return this.#agentRoleId;
    const roles = await this.request('roles', z.array(roleSchema), 'GET');
    const agent = roles.find((role) => role.name === 'Agent');
    if (!agent) {
      throw new ZammadAgentProvisioningError('INVALID_UPSTREAM_RESPONSE');
    }
    this.#agentRoleId = agent.id;
    return agent.id;
  }

  private async request<T>(
    path: string,
    schema: z.ZodType<T>,
    method: 'GET' | 'POST' | 'PUT',
    body?: object,
  ): Promise<T> {
    const response = await this.rawFetch(path, method, body);
    const expected = method === 'POST' ? [200, 201] : [200];
    if (!expected.includes(response.status)) {
      await response.body?.cancel();
      throw new ZammadAgentProvisioningError('UPSTREAM_UNAVAILABLE');
    }
    return this.parseJson(response, schema);
  }

  private async rawFetch(
    path: string,
    method: 'GET' | 'POST' | 'PUT',
    body?: object,
  ): Promise<Response> {
    try {
      return await fetch(`${this.#config.baseUrl}/api/v1/${path}`, {
        method,
        headers: {
          Authorization: `Token token=${this.#config.apiToken}`,
          Accept: 'application/json',
          ...(body
            ? {
                'Content-Type': 'application/json',
                'X-Zammad-Suppress-Notifications': 'true',
              }
            : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw new ZammadAgentProvisioningError('UPSTREAM_UNAVAILABLE');
    }
  }

  private async parseJson<T>(
    response: Response,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const mediaType = response.headers
      .get('content-type')
      ?.split(';')[0]
      .trim()
      .toLowerCase();
    if (mediaType !== 'application/json') {
      await response.body?.cancel();
      throw new ZammadAgentProvisioningError('INVALID_UPSTREAM_RESPONSE');
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new ZammadAgentProvisioningError('INVALID_UPSTREAM_RESPONSE');
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ZammadAgentProvisioningError('INVALID_UPSTREAM_RESPONSE');
    }
    return parsed.data;
  }
}

function splitName(
  displayName: string | null,
  username: string,
): { readonly firstname: string; readonly lastname: string } {
  const source = (displayName ?? '').trim() || username.trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) {
    return { firstname: parts[0] ?? username, lastname: '' };
  }
  return {
    firstname: parts[0],
    lastname: parts.slice(1).join(' '),
  };
}
