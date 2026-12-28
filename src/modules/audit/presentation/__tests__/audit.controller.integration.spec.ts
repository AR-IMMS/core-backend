import { Test } from '@nestjs/testing';
import { APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import { ClsService } from 'nestjs-cls';
import { getLoggerToken } from 'nestjs-pino';
import request from 'supertest';
import { ApiResponseInterceptor } from '@platform/http/api/api-response.interceptor';
import { CoreZodValidationPipe } from '@platform/http/validation/zod-validation.pipe';

import type { AuditEventPage, AuditRecordView } from '../../domain/audit-query';
import { GetAuditEventUseCase } from '../../application/get-audit-event.use-case';
import { ListAuditEventsUseCase } from '../../application/list-audit-events.use-case';
import { AuditController } from '../audit.controller';
import { HumanAccessGuard } from '@modules/iam/presentation/human-access.guard';
import { HumanPermissionGuard } from '@modules/iam/presentation/human-permission.guard';
import { PermissionCatalogService } from '@modules/iam/application/permission-catalog.service';
import type {
  AccessTokenVerifierPort,
  HumanSessionAccessPort,
} from '@modules/iam/application/ports/human-session-access.port';

describe('AuditController read integration', () => {
  let app: INestApplication;
  const events: AuditRecordView[] = [
    {
      eventId: 'v1-event',
      eventType: 'user.updated',
      eventVersion: 1,
      producer: 'users',
      actor: { type: 'user', id: 'admin-1' },
      action: 'update',
      resource: { type: 'user', id: 'user-2' },
      occurredAt: new Date('2026-10-10T00:00:00.000Z'),
      recordedAt: new Date('2026-10-10T00:00:01.000Z'),
      context: {},
      changes: [{ field: 'display_name', before: 'Old', after: 'New' }],
    },
    {
      eventId: 'v2-event',
      eventType: 'user.permissions.changed',
      eventVersion: 2,
      producer: 'iam',
      actor: { type: 'user', id: 'admin-1' },
      action: 'permissions.change',
      resource: { type: 'user', id: 'user-2' },
      occurredAt: new Date('2026-10-09T00:00:00.000Z'),
      recordedAt: new Date('2026-10-09T00:00:01.000Z'),
      context: {},
      changes: [
        {
          field: 'additional_permissions',
          before: ['user:read'],
          after: ['user:read', 'audit:read'],
        },
      ],
    },
  ];

  let listExecute: jest.Mock;

  beforeAll(async () => {
    const page: AuditEventPage = { items: events, nextCursor: null };
    listExecute = jest.fn().mockResolvedValue(page);
    const moduleRef = await Test.createTestingModule({
      controllers: [AuditController],
      providers: [
        {
          provide: APP_INTERCEPTOR,
          useClass: ApiResponseInterceptor,
        },
        {
          provide: ClsService,
          useValue: { getId: () => 'req-audit-test' },
        },
        {
          provide: getLoggerToken(ApiResponseInterceptor.name),
          useValue: {
            logger: { isLevelEnabled: () => false },
            debug: jest.fn(),
          },
        },
        {
          provide: ListAuditEventsUseCase,
          useValue: { execute: listExecute },
        },
        {
          provide: GetAuditEventUseCase,
          useValue: {
            execute: jest.fn((id: string) =>
              Promise.resolve(
                events.find((item) => item.eventId === id) ?? null,
              ),
            ),
          },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new CoreZodValidationPipe());
    const tokenVerifier: AccessTokenVerifierPort = {
      verifyAccessToken: (token) =>
        Promise.resolve(
          token === 'invalid'
            ? null
            : {
                userId: token === 'limited' ? 'limited-user' : 'admin-1',
                sessionId: 'session-1',
              },
        ),
    };
    const sessionAccess: HumanSessionAccessPort = {
      getActivePrincipal: (userId, sessionId) =>
        Promise.resolve({
          userId,
          role: userId === 'limited-user' ? 'OPERATOR' : 'IT_ADMIN',
          status: 'ACTIVE',
          sessionId,
          mustChangePassword: false,
          username: userId,
          email: `${userId}@example.test`,
          displayName: null,
          effectivePermissions:
            userId === 'limited-user' ? ['ticket:read'] : ['audit:read'],
          presencePreference: 'AUTOMATIC',
        }),
    };
    app.useGlobalGuards(
      new HumanAccessGuard(tokenVerifier, sessionAccess, new Reflector()),
      new HumanPermissionGuard(new Reflector(), new PermissionCatalogService()),
    );
    await app.init();
  });

  afterAll(() => app.close());

  /** It returns v1 scalar and v2 permission-array values with event versions intact. */
  test('lists v1 and v2 audit records without coercing changes', async () => {
    const response = await get<Array<Record<string, unknown>>>(
      '/api/v1/audit/events',
    );
    expect(response.body.data).toHaveLength(2);
    expect(response.body.data[0]).toMatchObject({
      event_id: 'v1-event',
      event_schema_version: 1,
      changes: [{ field: 'display_name', before: 'Old', after: 'New' }],
    });
    expect(response.body.data[1]).toMatchObject({
      event_id: 'v2-event',
      event_schema_version: 2,
      changes: [
        {
          field: 'additional_permissions',
          before: ['user:read'],
          after: ['user:read', 'audit:read'],
        },
      ],
    });
  });

  /** It returns the requested v2 record through the single-event response envelope. */
  test('reads a single v2 event and preserves arrays', async () => {
    const response = await get<{ changes: Array<{ after: unknown }> }>(
      '/api/v1/audit/events/v2-event',
    );
    expect(response.body.data.changes[0].after).toEqual([
      'user:read',
      'audit:read',
    ]);
  });

  /** It exports raw NDJSON and CEF without wrapping them in the JSON response envelope. */
  test('returns raw NDJSON and CEF when export query parameter is used', async () => {
    const ndjsonRes = await getRaw('/api/v1/audit/events?export=ndjson');
    expect(ndjsonRes.status).toBe(200);
    expect(ndjsonRes.headers['content-type']).toContain('application/x-ndjson');
    const lines = ndjsonRes.text.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
      event_id: 'v1-event',
    });

    const cefRes = await getRaw('/api/v1/audit/events?export=cef');
    expect(cefRes.status).toBe(200);
    expect(cefRes.headers['content-type']).toContain('text/plain');
    expect(cefRes.text.startsWith('CEF:0|')).toBe(true);
    expect(cefRes.text).not.toContain('"meta":');
  });

  /** It streams audit records across multiple cursor pages beyond the 100-row list limit. */
  test('streams multi-page NDJSON export from /audit/events/export', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      ...events[0],
      eventId: `evt-${i}`,
    }));
    const page2 = Array.from({ length: 5 }, (_, i) => ({
      ...events[1],
      eventId: `evt-${100 + i}`,
    }));
    listExecute
      .mockResolvedValueOnce({
        items: page1,
        nextCursor: {
          occurredAt: new Date('2026-10-10T00:00:00.000Z'),
          eventId: 'evt-99',
        },
      })
      .mockResolvedValueOnce({
        items: page2,
        nextCursor: null,
      });

    const res = await getRaw('/api/v1/audit/events/export?format=ndjson');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/x-ndjson');
    const lines = res.text.trim().split('\n');
    expect(lines).toHaveLength(105);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ event_id: 'evt-0' });
    expect(JSON.parse(lines[104] ?? '{}')).toMatchObject({
      event_id: 'evt-104',
    });
  });

  /** It forwards canonical agent_id queries and rejects non-canonical UUIDs. */
  test('filters audit events by canonical agent_id', async () => {
    const agentId = 'bfbfe8c8-2bf5-4b77-86b0-29071c9ca1e5';
    const ok = await get(`/api/v1/audit/events?agent_id=${agentId}`);
    expect(ok.status).toBe(200);
    const calls = listExecute.mock.calls as Array<
      [{ filters: { agentId?: string } }]
    >;
    expect(calls.at(-1)?.[0].filters.agentId).toBe(agentId);
    const bad = await get('/api/v1/audit/events?agent_id=INVALID');
    expect(bad.status).toBe(400);
  });

  /** It returns 401 when Audit has no valid IAM bearer principal. */
  test('requires a valid bearer principal before permission evaluation', async () => {
    const response = await get('/api/v1/audit/events', null);
    expect(response.status).toBe(401);
  });

  /** It returns 403 when an authenticated principal lacks audit:read. */
  test('denies an authenticated principal without audit:read', async () => {
    const response = await get('/api/v1/audit/events', 'limited');
    expect(response.status).toBe(403);
  });

  function get<T = unknown>(
    path: string,
    token: string | null = 'authorized',
  ): Promise<{
    status: number;
    body: { data: T };
  }> {
    let testRequest = request(app.getHttpServer() as Server).get(path);
    if (token)
      testRequest = testRequest.set('Authorization', `Bearer ${token}`);
    return new Promise((resolve, reject) => {
      testRequest.end((error, response) => {
        if (error) reject(new Error(String(error)));
        else resolve(response);
      });
    });
  }

  function getRaw(
    path: string,
    token: string | null = 'authorized',
  ): Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
    text: string;
  }> {
    let testRequest = request(app.getHttpServer() as Server).get(path);
    if (token)
      testRequest = testRequest.set('Authorization', `Bearer ${token}`);
    return new Promise((resolve, reject) => {
      testRequest.end((error, response) => {
        if (error) reject(new Error(String(error)));
        else resolve(response);
      });
    });
  }
});
