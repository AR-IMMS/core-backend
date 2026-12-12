import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Connection } from 'mongoose';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import request from 'supertest';
import { CoreModule } from '@/app/core.module';
import { APPLICATION_MONGO_MIGRATIONS } from '@/app/commands/mongo-migrations.registry';
import { seedSreDemoTopology } from '@/app/commands/seed-sre-demo-topology';
import { UserProvisioningService } from '@modules/iam/application/user-provisioning.service';
import { API_PREFIX } from '@platform/http';
import { resolveMongoTestConfig } from './mongodb-test-config';

function prepareTestEnv(): {
  readonly webhookToken: string;
  readonly sreAgentToken: string;
} {
  const mongo = resolveMongoTestConfig();
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const webhookToken =
    process.env.MONITORING_GRAFANA_WEBHOOK_TOKEN ??
    'phase2-e2e-grafana-webhook-token-01';
  const sreAgentToken =
    process.env.MONITORING_SRE_AGENT_TOKEN ?? 'phase2-e2e-sre-agent-token-01';

  delete process.env.FLEET_ENROLLMENT_EVENT_KEY;
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = mongo.uri;
  process.env.MONGODB_DB_NAME = mongo.dbName;
  process.env.IAM_JWT_PRIVATE_KEY = privateKey;
  process.env.IAM_JWT_PUBLIC_KEY = publicKey;
  process.env.IAM_BOOTSTRAP_USER_ID = '00000000-0000-4000-8000-000000000098';
  process.env.IAM_BOOTSTRAP_USERNAME = 'phase2-e2e-admin';
  process.env.IAM_BOOTSTRAP_EMAIL = 'phase2-e2e@example.test';
  process.env.IAM_BOOTSTRAP_PASSWORD = 'InitialPassword!2026';
  process.env.MONITORING_GRAFANA_WEBHOOK_TOKEN = webhookToken;
  process.env.MONITORING_SRE_AGENT_TOKEN = sreAgentToken;
  process.env.RESTATE_HOST_ENABLED = 'false';
  process.env.FLEET_UNLINK_API_ENABLED = 'false';
  process.env.TICKET_API_ENABLED = 'false';

  return { webhookToken, sreAgentToken };
}

async function loginWithPasswordReset(
  server: Server,
  identifier: string,
  initialPassword: string,
  newPassword: string,
): Promise<string> {
  const res = await request(server)
    .post('/api/v1/auth/login')
    .send({ identifier, password: initialPassword })
    .expect(200);
  const body = (
    res.body as {
      data: { access_token: string; must_change_password?: boolean };
    }
  ).data;
  if (!body.must_change_password) {
    return body.access_token;
  }

  await request(server)
    .post('/api/v1/auth/change-password')
    .set('Authorization', `Bearer ${body.access_token}`)
    .send({
      current_password: initialPassword,
      new_password: newPassword,
    })
    .expect(200);

  const second = await request(server)
    .post('/api/v1/auth/login')
    .send({ identifier, password: newPassword })
    .expect(200);
  return (second.body as { data: { access_token: string } }).data.access_token;
}

async function readSseChunk(
  url: string,
  token: string,
  lastEventId?: string,
): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}),
      },
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    const reader = response.body?.getReader();
    assert.ok(reader);
    const decoder = new TextDecoder();
    let collected = '';
    while (collected.length < 40) {
      const { value, done } = await reader.read();
      if (done) break;
      collected += decoder.decode(value, { stream: true });
      if (collected.includes('\n\n')) {
        break;
      }
    }
    await reader.cancel();
    return collected;
  } finally {
    clearTimeout(timeout);
  }
}

async function main(): Promise<void> {
  const { webhookToken, sreAgentToken } = prepareTestEnv();
  const moduleRef = await Test.createTestingModule({
    imports: [CoreModule],
  }).compile();

  const app: INestApplication = moduleRef.createNestApplication();
  app.setGlobalPrefix(API_PREFIX);
  await app.listen(0, '127.0.0.1');

  const connection = app.get<Connection>(getConnectionToken());
  const server = app.getHttpServer() as Server;
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await connection.dropDatabase();
    for (const migration of APPLICATION_MONGO_MIGRATIONS) {
      await migration.up(connection);
    }
    await seedSreDemoTopology(connection);

    const provisioning = app.get(UserProvisioningService, { strict: false });
    await provisioning.bootstrapInitialAdmin({
      userId: process.env.IAM_BOOTSTRAP_USER_ID,
      username: process.env.IAM_BOOTSTRAP_USERNAME,
      email: process.env.IAM_BOOTSTRAP_EMAIL,
      initialPassword: process.env.IAM_BOOTSTRAP_PASSWORD,
    });

    const adminToken = await loginWithPasswordReset(
      server,
      'phase2-e2e-admin',
      'InitialPassword!2026',
      'SharedE2EPassword!2026',
    );

    const db = connection.db;
    assert.ok(db);
    const adminDoc = await db
      .collection('iam_users')
      .findOne({ username: 'phase2-e2e-admin' });
    assert.ok(adminDoc?.passwordHash);

    await db.collection('iam_users').insertMany([
      {
        userId: '00000000-0000-4000-8000-000000000101',
        username: 'phase2-operator',
        normalizedUsername: 'phase2-operator',
        email: 'phase2-op@example.test',
        normalizedEmail: 'phase2-op@example.test',
        role: 'OPERATOR',
        status: 'ACTIVE',
        additionalPermissions: [],
        passwordHash: adminDoc.passwordHash,
        mustChangePassword: false,
        auditSequence: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        userId: '00000000-0000-4000-8000-000000000102',
        username: 'phase2-tech',
        normalizedUsername: 'phase2-tech',
        email: 'phase2-tech@example.test',
        normalizedEmail: 'phase2-tech@example.test',
        role: 'TECHNICIAN',
        status: 'ACTIVE',
        additionalPermissions: [],
        passwordHash: adminDoc.passwordHash,
        mustChangePassword: false,
        auditSequence: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const operatorToken = await loginWithPasswordReset(
      server,
      'phase2-operator',
      'SharedE2EPassword!2026',
      'SharedE2EPassword!2026',
    );
    const technicianToken = await loginWithPasswordReset(
      server,
      'phase2-tech',
      'SharedE2EPassword!2026',
      'SharedE2EPassword!2026',
    );

    // 1. Multi-alert deterministic correlation:
    // edge-worker + edge-gateway (d=1) correlate into 1 CANDIDATE; ghost-node-99 stays isolated
    const multiPayload = {
      receiver: 'ar-imms-core-webhook',
      status: 'firing',
      alerts: [
        {
          status: 'firing',
          fingerprint: 'p2-fp-worker',
          startsAt: '2026-12-12T09:00:00Z',
          endsAt: '0001-01-01T00:00:00Z',
          labels: {
            alertname: 'WorkloadMemoryHigh',
            service_name: 'edge-worker',
            severity: 'high',
            signal_class: 'metric',
          },
        },
        {
          status: 'firing',
          fingerprint: 'p2-fp-gateway',
          startsAt: '2026-12-12T09:00:10Z',
          endsAt: '0001-01-01T00:00:00Z',
          labels: {
            alertname: 'ServiceLatencyHigh',
            service_name: 'edge-gateway',
            severity: 'critical',
            signal_class: 'trace',
          },
        },
        {
          status: 'firing',
          fingerprint: 'p2-fp-ghost',
          startsAt: '2026-12-12T09:00:15Z',
          endsAt: '0001-01-01T00:00:00Z',
          labels: {
            alertname: 'HostCpuHigh',
            host_name: 'ghost-node-99',
            severity: 'medium',
            signal_class: 'metric',
          },
        },
      ],
    };

    const ingestRes = await request(server)
      .post('/api/v1/monitoring/alerts/grafana')
      .set('Authorization', `Bearer ${webhookToken}`)
      .send(multiPayload)
      .expect(202);

    const ingestData = (
      ingestRes.body as {
        data: {
          received: number;
          linked: number;
          unresolved: number;
          affected_incident_ids: string[];
        };
      }
    ).data;
    assert.equal(ingestData.received, 3);
    assert.equal(ingestData.linked, 2);
    assert.equal(ingestData.unresolved, 1);
    assert.equal(ingestData.affected_incident_ids.length, 2);

    // Inspect incidents list via OPERATOR JWT
    const listRes = await request(server)
      .get('/api/v1/incidents?status=CANDIDATE')
      .set('Authorization', `Bearer ${operatorToken}`)
      .expect(200);
    const listItems = (
      listRes.body as {
        data: Array<{
          incident_id: string;
          asset_refs: string[];
          alert_count: number;
          severity: string;
          site_id: string | null;
          room_id: string | null;
        }>;
      }
    ).data;
    assert.equal(listItems.length, 2);

    const correlatedIncident = listItems.find((i) => i.alert_count === 2);
    const unresolvedIncident = listItems.find((i) => i.alert_count === 1);
    assert.ok(correlatedIncident);
    assert.ok(unresolvedIncident);
    assert.equal(correlatedIncident.severity, 'CRITICAL');
    assert.equal(correlatedIncident.site_id, 'site-dc-main');
    assert.equal(correlatedIncident.room_id, 'room-hall-a');
    assert.deepEqual([...correlatedIncident.asset_refs].sort(), [
      'workload:edge-gateway',
      'workload:edge-worker',
    ]);
    assert.deepEqual(unresolvedIncident.asset_refs, []);

    const incidentId = correlatedIncident.incident_id;

    // 2. SSE Last-Event-ID replay returns candidate_created event
    const sseReplay = await readSseChunk(
      `${baseUrl}/api/v1/incidents/stream`,
      operatorToken,
      '0',
    );
    assert.match(sseReplay, /incident\.candidate_created/);
    assert.match(sseReplay, new RegExp(incidentId));

    // 3. RBAC check: TECHNICIAN gets 403 on confirm/dismiss
    await request(server)
      .post(`/api/v1/incidents/${incidentId}/confirm`)
      .set('Authorization', `Bearer ${technicianToken}`)
      .send({})
      .expect(403);

    // 4. Invalid transition check (CANDIDATE -> resolve -> 409)
    await request(server)
      .post(`/api/v1/incidents/${incidentId}/resolve`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ resolution_summary: 'Too early' })
      .expect(409);

    // 5. Confirm CANDIDATE -> OPEN (with Idempotency-Key + mismatch 409 check)
    const confirmRes = await request(server)
      .post(`/api/v1/incidents/${incidentId}/confirm`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .set('Idempotency-Key', 'p2-confirm-1')
      .send({ reason: 'Verified multi-signal impact' })
      .expect(200);
    assert.equal(
      (confirmRes.body as { data: { status: string } }).data.status,
      'OPEN',
    );

    await request(server)
      .post(`/api/v1/incidents/${incidentId}/confirm`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .set('Idempotency-Key', 'p2-confirm-1')
      .send({ reason: 'Different payload causes 409' })
      .expect(409);

    // 6. Override severity (F3-BR-06)
    const sevRes = await request(server)
      .patch(`/api/v1/incidents/${incidentId}/severity`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ severity: 'HIGH', reason: 'Downgraded after cache warm-up' })
      .expect(200);
    const sevData = (
      sevRes.body as {
        data: { severity: string; derived_severity: string };
      }
    ).data;
    assert.equal(sevData.severity, 'HIGH');
    assert.equal(sevData.derived_severity, 'CRITICAL');

    // 7. AI SRE Investigation callback (401 bad token -> 201 valid token)
    const reportPayload = {
      investigation_id: 'inv-phase2-e2e-1',
      model: 'mock-sre-v1',
      graph_version: 'agv1_test',
      hypotheses: [
        {
          root_asset_ref: 'workload:edge-worker',
          confidence: 0.91,
          summary: 'Memory pressure in edge-worker degraded gateway latency',
          evidence_refs: ['prom:container_memory_usage_total_bytes'],
        },
      ],
      missing_data: [],
      checklist_draft: [
        {
          step_id: 'step-1',
          title: 'Inspect edge-worker memory limit and restart pod',
          runbook_ref: 'runbooks/edge-worker-oom.md',
          risk: 'LOW',
        },
      ],
      cost: {
        tool_calls: 3,
        prompt_tokens: 400,
        completion_tokens: 120,
        wall_clock_ms: 850,
      },
      generated_at: '2026-12-12T09:02:00Z',
    };

    await request(server)
      .post(`/api/v1/incidents/${incidentId}/investigations`)
      .set('Authorization', 'Bearer wrong-agent-token')
      .send(reportPayload)
      .expect(401);

    const invRes = await request(server)
      .post(`/api/v1/incidents/${incidentId}/investigations`)
      .set('Authorization', `Bearer ${sreAgentToken}`)
      .send(reportPayload)
      .expect(201);
    assert.equal(
      (
        invRes.body as {
          data: { investigations: Array<{ investigation_id: string }> };
        }
      ).data.investigations[0]?.investigation_id,
      'inv-phase2-e2e-1',
    );

    // 8. Prepare Ticket Draft (F3-BR-09)
    const draftRes = await request(server)
      .post(`/api/v1/incidents/${incidentId}/ticket-draft`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        title: 'Remediate edge-worker memory saturation',
        description: 'Review runbooks/edge-worker-oom.md checklist',
      })
      .expect(201);
    assert.ok((draftRes.body as { data: { draft_id: string } }).data.draft_id);

    // 9. Recovery Watcher: resolve all linked alerts -> auto-transitions OPEN -> VERIFYING
    await request(server)
      .post('/api/v1/monitoring/alerts/grafana')
      .set('Authorization', `Bearer ${webhookToken}`)
      .send({
        receiver: 'ar-imms-core-webhook',
        status: 'resolved',
        alerts: multiPayload.alerts.slice(0, 2).map((alert) => ({
          ...alert,
          status: 'resolved',
          endsAt: '2026-12-12T09:05:00Z',
        })),
      })
      .expect(202);

    const verifyingDetail = await request(server)
      .get(`/api/v1/incidents/${incidentId}`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .expect(200);
    const verifyingData = (
      verifyingDetail.body as {
        data: {
          status: string;
          recovery_observed: boolean;
          blast_radius_asset_refs: string[];
        };
      }
    ).data;
    assert.equal(verifyingData.status, 'VERIFYING');
    assert.equal(verifyingData.recovery_observed, true);
    assert.ok(verifyingData.blast_radius_asset_refs.length > 0);

    // 10. Resolve (VERIFYING -> RESOLVED) -> Close (RESOLVED -> CLOSED) -> Dismiss test on unresolved
    const resolveRes = await request(server)
      .post(`/api/v1/incidents/${incidentId}/resolve`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ resolution_summary: 'Service metrics stabilized' })
      .expect(200);
    assert.equal(
      (resolveRes.body as { data: { status: string } }).data.status,
      'RESOLVED',
    );

    const closeRes = await request(server)
      .post(`/api/v1/incidents/${incidentId}/close`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ closure_note: 'Closed after operator sign-off' })
      .expect(200);
    assert.equal(
      (closeRes.body as { data: { status: string } }).data.status,
      'CLOSED',
    );

    const dismissRes = await request(server)
      .post(`/api/v1/incidents/${unresolvedIncident.incident_id}/dismiss`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ reason: 'Ephemeral test host removed' })
      .expect(200);
    assert.equal(
      (dismissRes.body as { data: { status: string } }).data.status,
      'DISMISSED',
    );

    console.log(
      'PASS: Phase 2 Incident correlation, RBAC, SSE, Recovery Watcher, and lifecycle E2E verified.',
    );
  } finally {
    await connection.dropDatabase();
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
