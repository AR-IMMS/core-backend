import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Reflector } from '@nestjs/core';
import { HTTP_ROUTE_POLICY_METADATA } from '@platform/http/api';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { CoreZodValidationPipe } from '@platform/http/validation/zod-validation.pipe';
import { HumanPermissionGuard } from '@modules/iam/presentation/human-permission.guard';
import { PermissionCatalogService } from '@modules/iam/application/permission-catalog.service';
import { getRolePermissions } from '@modules/iam/domain/role-permissions';
import { TicketWorkflow } from '../application/ticket-workflow';
import { TicketOperationError } from '../application/ticket-journal';
import { TicketExtrasController } from './ticket-extras.controller';
import { TicketEvidence } from '../application/ticket-evidence';
import { TicketController } from './ticket.controller';
import { TicketNotificationsController } from './ticket-notifications.controller';
import { TicketNotifications } from '../application/ticket-notifications';
import { TicketWorkflowController } from './ticket-workflow.controller';

const actor = '403678c5-a90b-4a06-9a7d-318f27a3c639';
const fixture = {
  externalTicketId: 10,
  number: '11010',
  title: 'Safe projection',
  stateId: 2,
  priorityId: 2,
  createdAt: '2026-11-20T00:00:00Z',
  updatedAt: '2026-11-20T00:01:00Z',
  groupId: 2,
  nativeOwnerId: 5,
  customerId: 7,
  businessOwner: { kind: 'reference', externalUserId: 4 },
};

describe('Public Ticket HTTP contract', () => {
  const execute = jest.fn();
  const list = jest.fn();
  const readModels = jest.fn();
  const summary = jest.fn();
  const getLinks = jest.fn();
  const articlePage = jest.fn();
  const timeline = jest.fn();
  const projection = {
    ticket: fixture,
    state: 'OPEN',
    pending_until: null,
    business_owner: null,
    assignee: null,
    opened_by: null,
    asset_summary: { count: 0, primary_name: null },
    has_incident: false,
    is_archived: false,
  };
  const responsibilities = jest.fn();
  const transition = jest.fn();
  const create = jest.fn();
  const reopen = jest.fn();
  const archived = jest.fn();
  const priorities = jest.fn();
  const stateCatalog = jest.fn();
  const responsibilityNames = jest.fn();
  const eligibleUsers = jest.fn();
  const archive = jest.fn();
  const writeEvidence = jest.fn();
  const content = jest.fn();
  const notifications = { list: jest.fn(), markRead: jest.fn() };
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [
        TicketNotificationsController,
        TicketExtrasController,
        TicketController,
        TicketWorkflowController,
      ],
      providers: [
        { provide: TicketNotifications, useValue: notifications },
        {
          provide: TicketEvidence,
          useValue: { write: writeEvidence, content },
        },
        {
          provide: TicketWorkflow,
          useValue: {
            detail: execute,
            list,
            readModels,
            summary,
            getLinks,
            articlePage,
            timeline,
            responsibilities,
            transition,
            create,
            reopen,
            archived,
            priorities,
            stateCatalog,
            responsibilityNames,
            eligibleUsers,
            archive,
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new CoreZodValidationPipe());
    app.useGlobalGuards(
      new HumanPermissionGuard(new Reflector(), new PermissionCatalogService()),
    );
    // Authentication itself is exercised by the live-session runner, not synthetic here.
    app.use((req: Request, _response: Response, next: NextFunction) => {
      const role =
        req.headers.authorization === 'Bearer fixture'
          ? 'OPERATOR'
          : req.headers.authorization === 'Bearer technician-fixture'
            ? 'TECHNICIAN'
            : undefined;
      if (role)
        Object.assign(req, {
          user: {
            userId: actor,
            role,
            status: 'ACTIVE',
            effectivePermissions: getRolePermissions(role),
          },
        });
      next();
    });
    await app.init();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    readModels.mockResolvedValue([]);
  });
  afterAll(() => app.close());

  function api() {
    return request(app.getHttpServer() as Server);
  }

  it('serves the caller inbox and validates acknowledgement IDs', async () => {
    const path = '/api/v1/ticket-notifications';
    const id = '55520a7c-aaaa-440a-8bed-2dc60509baa9';
    notifications.list.mockResolvedValue({ items: [], unread_count: 0 });
    notifications.markRead.mockResolvedValue({ updated_count: 1 });
    await api().get(path).expect(403);
    await api()
      .get(path)
      .set('Authorization', 'Bearer technician-fixture')
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(notifications.list).toHaveBeenCalledWith(actor);
    for (const body of [
      { ids: [id, id] },
      { ids: ['invalid'] },
      { ids: [id], user_id: actor },
    ]) {
      await api()
        .post(path + '/read')
        .set('Authorization', 'Bearer technician-fixture')
        .send(body)
        .expect(400);
    }
    expect(notifications.markRead).not.toHaveBeenCalled();
    await api()
      .post(path + '/read')
      .set('Authorization', 'Bearer technician-fixture')
      .send({ ids: [id] })
      .expect(200);
    expect(notifications.markRead).toHaveBeenCalledWith(actor, [id]);
    notifications.markRead.mockRejectedValue(
      new TicketOperationError('NOT_FOUND'),
    );
    await api()
      .post(path + '/read')
      .set('Authorization', 'Bearer technician-fixture')
      .send({ ids: [id] })
      .expect(404);
  });
  it('serves lifecycle IDs and scoped responsibility names using ticket:read', async () => {
    const states = { NEW: 11, OPEN: 12, PENDING: 13, CLOSED: 14 };
    const names = {
      business_owner_name: 'Operator Name',
      assignee_name: 'Technician Name',
    };
    stateCatalog.mockResolvedValue(states);
    responsibilityNames.mockResolvedValue(names);
    await api()
      .get('/api/v1/tickets/metadata/states')
      .set('Authorization', 'Bearer technician-fixture')
      .expect(200, states);
    await api().get('/api/v1/tickets/10/responsibilities').expect(403);
    expect(responsibilityNames).not.toHaveBeenCalled();
    await api()
      .get('/api/v1/tickets/10/responsibilities')
      .set('Authorization', 'Bearer technician-fixture')
      .expect(200, names);
    expect(responsibilityNames).toHaveBeenCalledWith(actor, 10);
    responsibilityNames.mockRejectedValue(
      new TicketOperationError('NOT_FOUND'),
    );
    await api()
      .get('/api/v1/tickets/11/responsibilities')
      .set('Authorization', 'Bearer technician-fixture')
      .expect(404);
  });

  it('routes static archive and priority endpoints before canonical detail and applies guard policy', async () => {
    archived.mockResolvedValue({ items: [], next: null });
    priorities.mockResolvedValue([{ id: 27, label: 'High', color: 'amber' }]);
    await api()
      .get('/api/v1/tickets/archived')
      .set('Authorization', 'Bearer fixture')
      .expect(200);
    expect(archived).toHaveBeenCalledWith(actor, 0, 20);
    await api()
      .get('/api/v1/tickets/metadata/priorities')
      .set('Authorization', 'Bearer technician-fixture')
      .expect(200);
    expect(priorities).toHaveBeenCalledWith(actor);
    await api()
      .post('/api/v1/tickets/10/archive')
      .set('Authorization', 'Bearer technician-fixture')
      .send({ reason: 'fixture' })
      .expect(403);
    expect(archive).not.toHaveBeenCalled();
    await api()
      .post('/api/v1/tickets/10/archive')
      .set('Authorization', 'Bearer fixture')
      .send({ reason: 'fixture' })
      .expect(400);
    expect(archive).not.toHaveBeenCalled();
  });
  it('requires a Ticket Operator permission, parses search and pages, and keeps failures private', async () => {
    const path = '/api/v1/tickets/eligible-users';
    const position = '000000000000000000000001';
    eligibleUsers.mockResolvedValue({
      items: [
        {
          id: actor,
          username: 'operator',
          display_name: null,
          role: 'OPERATOR',
          status: 'ACTIVE',
        },
      ],
      next: position,
    });
    await api().get(path).expect(403); // This fixture only installs the permission guard.
    await api()
      .get(path)
      .set('Authorization', 'Bearer technician-fixture')
      .expect(403);
    await api()
      .get(path + '?page_size=26')
      .set('Authorization', 'Bearer fixture')
      .expect(400);
    await api()
      .get(path + '?cursor=bad')
      .set('Authorization', 'Bearer fixture')
      .expect(400);
    expect(eligibleUsers).not.toHaveBeenCalled();
    await api()
      .get(path)
      .query({ cursor: position, search: 'Operator', page_size: 1 })
      .set('Authorization', 'Bearer fixture')
      .expect(200);
    expect(eligibleUsers).toHaveBeenCalledWith(actor, 'Operator', 1, position);
    eligibleUsers.mockRejectedValue(new Error('internal information'));
    await api().get(path).set('Authorization', 'Bearer fixture').expect(503);
  });
  it('reads the binary upload only inside the authorized application callback and routes raw protected content', async () => {
    const bytes = Buffer.from([0, 1, 3, 255]);
    writeEvidence.mockImplementation(
      async (
        _actor: string,
        _ticket: number,
        _grant: string,
        read: () => Promise<Buffer>,
      ) => {
        expect(await read()).toEqual(bytes);
        return { upload_id: 'fixture' };
      },
    );
    await api()
      .put('/api/v1/tickets/10/evidence/uploads')
      .set('Authorization', 'Bearer fixture')
      .set('Content-Type', 'application/octet-stream')
      .set('X-Evidence-Grant', 'fixture')
      .send(bytes)
      .expect(200);
    content.mockResolvedValue({
      row: { mimeType: 'application/pdf', fileName: 'fixture.pdf' },
      bytes,
      disposition: 'attachment',
    });
    await api()
      .post(
        '/api/v1/tickets/10/evidence/55555555-5555-4555-8555-555555555555/content',
      )
      .set('Authorization', 'Bearer fixture')
      .send({ grant: 'fixture' })
      .expect('X-Content-Type-Options', 'nosniff')
      .expect('Content-Type', 'application/pdf')
      .expect(200);
  });
  it('publishes the notification inbox and read constraints in runtime Swagger', () => {
    const swagger = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
    );
    expect(swagger.paths['/api/v1/ticket-notifications'].get).toMatchObject({
      'x-required-permissions': ['ticket:read'],
      responses: {
        200: {
          content: {
            'application/json': {
              schema: {
                properties: {
                  data: {
                    properties: {
                      items: { maxItems: 20 },
                      unread_count: { minimum: 0 },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    expect(
      swagger.paths['/api/v1/ticket-notifications/read'].post,
    ).toMatchObject({
      'x-required-permissions': ['ticket:read'],
      requestBody: {
        content: {
          'application/json': {
            schema: {
              properties: {
                ids: { uniqueItems: true, minItems: 1, maxItems: 20 },
              },
            },
          },
        },
      },
    });
  });

  it('uses the work permission only for progress and internal Articles in guards and Swagger', () => {
    const swagger = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
    );
    const routes = [
      ['status', '/{ticket_id}/status', 'post', 'ticket:work'],
      ['appendArticle', '/{ticket_id}/articles', 'post', 'ticket:work'],
      [
        'responsibilities',
        '/{ticket_id}/responsibilities',
        'patch',
        'ticket:manage',
      ],
      ['information', '/{ticket_id}', 'patch', 'ticket:manage'],
      ['setLinks', '/{ticket_id}/links', 'patch', 'ticket:manage'],
      ['reopen', '/{ticket_id}/reopen', 'post', 'ticket:manage'],
      ['close', '/{ticket_id}/close', 'post', 'ticket:close'],
      ['create', '', 'post', 'ticket:create'],
    ] as const;
    const reflector = new Reflector();
    for (const [name, route, method, permission] of routes) {
      const handler: unknown = Object.getOwnPropertyDescriptor(
        TicketWorkflowController.prototype,
        name,
      )?.value;
      if (typeof handler !== 'function')
        throw new Error('Missing Ticket handler');
      expect(reflector.get(HTTP_ROUTE_POLICY_METADATA, handler)).toEqual({
        kind: 'permissions',
        permissions: [permission],
      });
      expect(swagger.paths['/api/v1/tickets' + route][method]).toMatchObject({
        'x-required-permissions': [permission],
      });
    }
  });

  it('uses the trusted request actor and returns only public detail fields', async () => {
    execute.mockResolvedValue({
      ...projection,
      description: 'Initial description',
    });
    const result = await api()
      .get('/api/v1/tickets/10')
      .set('Authorization', 'Bearer fixture')
      .expect('cache-control', 'no-store')
      .expect(200);
    expect(result.body).toEqual({
      ticket_id: 10,
      number: '11010',
      title: 'Safe projection',
      state_id: 2,
      priority_id: 2,
      created_at: fixture.createdAt,
      updated_at: fixture.updatedAt,
      state: 'OPEN',
      pending_until: null,
      business_owner: null,
      assignee: null,
      opened_by: null,
      asset_summary: { count: 0, primary_name: null },
      has_incident: false,
      is_archived: false,
      description: 'Initial description',
    });
    expect(execute).toHaveBeenCalledWith(actor, 10);
  });

  it.each(['01', '1e2', '9007199254740992', '10?expand=true'])(
    'rejects invalid request without calling the Ticket query: %s',
    async (id) => {
      await api()
        .get(`/api/v1/tickets/${id}`)
        .set('Authorization', 'Bearer fixture')
        .expect(400);
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('serves enriched list search, articles, links, summary and timeline with the existing guard', async () => {
    const root = '/api/v1/tickets';
    list.mockResolvedValue({ tickets: [fixture], next: null });
    readModels.mockResolvedValue([
      { ...projection, state: 'PENDING', pending_until: fixture.updatedAt },
    ]);
    summary.mockResolvedValue({ all_active: 1 });
    getLinks.mockResolvedValue({
      incidentId: null,
      assetIds: [],
      maintenanceIds: [],
      incident: null,
      assets: [],
      maintenanceActivities: [],
    });
    articlePage.mockResolvedValue({
      articles: [
        {
          id: 1,
          type: 'note',
          internal: true,
          text: 'Text',
          createdAt: fixture.createdAt,
          isInitialDescription: true,
          author: null,
        },
      ],
      next: null,
    });
    const position = {
      occurredAt: fixture.updatedAt,
      eventId: '55520a7c-aaaa-440a-8bed-2dc60509baa9',
    };
    timeline.mockResolvedValue({ entries: [], next: position });
    const active = () => 'Bearer technician-fixture';
    for (const search of ['#42003', 'srv-api-prod-01', 'PostgreSQL']) {
      const result = await api()
        .get(root)
        .query({ search })
        .set('Authorization', active())
        .expect(200);
      expect(result.body).toMatchObject({
        items: [
          {
            ticket_id: 10,
            state: 'PENDING',
            pending_until: fixture.updatedAt,
            is_archived: false,
          },
        ],
        pagination: { next_cursor: null },
      });
      expect(list).toHaveBeenLastCalledWith(
        actor,
        expect.objectContaining({ search }),
      );
    }
    for (const search of ['foo*', 'title:secret', 'a OR b"', '%']) {
      await api()
        .get(root)
        .query({ search })
        .set('Authorization', active())
        .expect(400);
    }
    await api()
      .get(root + '/summary')
      .expect(403);
    await api()
      .get(root + '/summary')
      .set('Authorization', active())
      .expect(200, { all_active: 1 })
      .expect('Cache-Control', 'no-store');
    const articles = await api()
      .get(root + '/10/articles')
      .set('Authorization', active())
      .expect(200);
    expect(articles.body).toMatchObject({
      items: [{ article_id: 1, is_initial_description: true, author: null }],
    });
    await api()
      .get(root + '/10/links')
      .set('Authorization', active())
      .expect(200, {
        incident_id: null,
        asset_ids: [],
        maintenance_activity_ids: [],
        incident: null,
        assets: [],
        maintenance_activities: [],
      });
    const cursor = Buffer.from(
      position.occurredAt + '|' + position.eventId,
    ).toString('base64url');
    await api()
      .get(root + '/10/timeline')
      .query({ cursor, page_size: 1 })
      .set('Authorization', active())
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(timeline).toHaveBeenCalledWith(actor, 10, position, 1);
    await api()
      .get(root + '/10/timeline')
      .query({ cursor: 'invalid' })
      .set('Authorization', active())
      .expect(400);
    const swagger = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
    );
    for (const route of [root + '/summary', root + '/{ticket_id}/timeline']) {
      expect(swagger.paths[route].get).toMatchObject({
        'x-required-permissions': ['ticket:read'],
      });
    }
  });

  it('requires an authenticated principal and hides both inaccessible and missing Tickets', async () => {
    // This harness exercises the permission guard without the session guard.
    await api().get('/api/v1/tickets/10').expect(403);
    execute.mockRejectedValue(new TicketOperationError('NOT_FOUND'));
    const denied = await api()
      .get('/api/v1/tickets/10')
      .set('Authorization', 'Bearer fixture')
      .expect(404);
    const missing = await api()
      .get('/api/v1/tickets/10')
      .set('Authorization', 'Bearer fixture')
      .expect(404);
    expect(denied.body).toEqual(missing.body);
  });

  it('sanitizes dependencies and ambiguous outcomes', async () => {
    execute.mockRejectedValueOnce(new Error('sensitive upstream body'));
    const error = await api()
      .get('/api/v1/tickets/10')
      .set('Authorization', 'Bearer fixture')
      .expect(503);
    expect(error.text).not.toContain('sensitive');
    transition.mockRejectedValueOnce(new TicketOperationError('UNRESOLVED'));
    await api()
      .post('/api/v1/tickets/10/status')
      .set('Authorization', 'Bearer fixture')
      .set('Idempotency-Key', randomUUID())
      .send({ state: 'OPEN' })
      .expect(409);
  });

  it('requires a valid operation key and rejects raw upstream fields', async () => {
    await api()
      .patch('/api/v1/tickets/10/responsibilities')
      .set('Authorization', 'Bearer fixture')
      .set('Idempotency-Key', randomUUID())
      .send({ owner_id: 5 })
      .expect(400);
    await api()
      .patch('/api/v1/tickets/10/responsibilities')
      .set('Authorization', 'Bearer fixture')
      .send({ assignee_user_id: actor })
      .expect(400);
    expect(responsibilities).not.toHaveBeenCalled();
  });

  it('TC-WF04-03/06/08: blocks unauthorized create, self-assignment and reopen before workflow dispatch', async () => {
    const operationKey = randomUUID();
    const techCall = (method: 'post' | 'patch', path: string) =>
      api()
        [method](path)
        .set('Authorization', 'Bearer technician-fixture')
        .set('Idempotency-Key', operationKey);
    await techCall('post', '/api/v1/tickets')
      .send({
        title: 'Fixture',
        description: 'Fixture note',
        priority_id: 2,
        business_owner_user_id: actor,
        assignee_user_id: actor,
      })
      .expect(403);
    await techCall('patch', '/api/v1/tickets/10/responsibilities')
      .send({ assignee_user_id: actor })
      .expect(403);
    await techCall('post', '/api/v1/tickets/10/reopen')
      .send({ reason: 'Fixture' })
      .expect(403);
    expect(create).not.toHaveBeenCalled();
    expect(responsibilities).not.toHaveBeenCalled();
    expect(reopen).not.toHaveBeenCalled();
  });

  it('TC-WF04-19: rejects terminal state through the progress DTO before dispatch', async () => {
    await api()
      .post('/api/v1/tickets/10/status')
      .set('Authorization', 'Bearer technician-fixture')
      .set('Idempotency-Key', randomUUID())
      .send({ state: 'CLOSED' })
      .expect(400);
    expect(transition).not.toHaveBeenCalled();
  });
});
