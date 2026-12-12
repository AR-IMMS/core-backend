import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import * as restate from '@restatedev/restate-sdk';
import type { Connection } from 'mongoose';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { CoreModule } from '@/app/core.module';
import { APPLICATION_MONGO_MIGRATIONS } from '@/app/commands/mongo-migrations.registry';
import { seedSreDemoTopology } from '@/app/commands/seed-sre-demo-topology';
import { UserProvisioningService } from '@modules/iam/application/user-provisioning.service';
import {
  INVESTIGATION_WORKFLOW_SIGNAL_PORT,
  type InvestigationWorkflowSignalPort,
} from '@modules/incidents/application/investigation-workflow-signal.port';
import {
  SRE_AGENT_DISPATCH_PORT,
  type InvestigationContextPayload,
  type SreAgentDispatchPort,
} from '@modules/incidents/application/investigation-dispatch.port';
import { IncidentInvestigationWorkflow } from '@modules/incidents/presentation/restate/incident-investigation.workflow';
import { OutboxRelayService } from '@platform/events';
import { API_PREFIX } from '@platform/http';
import { resolveMongoTestConfig } from './mongodb-test-config';

function prepareTestEnv() {
  const mongo = resolveMongoTestConfig();
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const webhookToken =
    process.env.MONITORING_GRAFANA_WEBHOOK_TOKEN ??
    'phase3-e2e-grafana-webhook-token-01';
  const sreAgentToken =
    process.env.MONITORING_SRE_AGENT_TOKEN ?? 'phase3-e2e-sre-agent-token-01';

  delete process.env.FLEET_ENROLLMENT_EVENT_KEY;
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = mongo.uri;
  process.env.MONGODB_DB_NAME = mongo.dbName;
  process.env.IAM_JWT_PRIVATE_KEY = privateKey;
  process.env.IAM_JWT_PUBLIC_KEY = publicKey;
  process.env.IAM_BOOTSTRAP_USER_ID = '00000000-0000-4000-8000-000000000097';
  process.env.IAM_BOOTSTRAP_USERNAME = 'phase3-e2e-admin';
  process.env.IAM_BOOTSTRAP_EMAIL = 'phase3-e2e@example.test';
  process.env.IAM_BOOTSTRAP_PASSWORD = 'InitialPassword!2026';
  process.env.MONITORING_GRAFANA_WEBHOOK_TOKEN = webhookToken;
  process.env.MONITORING_SRE_AGENT_TOKEN = sreAgentToken;
  process.env.INCIDENT_AUTO_INVESTIGATION_ENABLED = 'true';
  process.env.SRE_AGENT_BASE_URL = 'http://sre-agent.test:8090';
  process.env.SRE_AGENT_DISPATCH_TOKEN = 'phase3-e2e-dispatch-token-01';
  process.env.INCIDENT_INVESTIGATION_SUBMISSION_KEY =
    'phase3-e2e-submission-hmac-key-0123456';
  process.env.INCIDENT_INVESTIGATION_TIMEOUT_SECONDS = '30';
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
  if (!body.must_change_password) return body.access_token;

  await request(server)
    .post('/api/v1/auth/change-password')
    .set('Authorization', `Bearer ${body.access_token}`)
    .send({ current_password: initialPassword, new_password: newPassword })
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
  lastEventId: string,
): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Last-Event-ID': lastEventId,
      },
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    const reader = response.body?.getReader();
    if (!reader) return '';
    const decoder = new TextDecoder();
    let collected = '';
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      collected += decoder.decode(next.value, { stream: true });
      if (collected.includes('incident.investigation_ready')) {
        controller.abort();
        break;
      }
    }
    return collected;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') return '';
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function run(): Promise<void> {
  const env = prepareTestEnv();
  const dispatchedContexts: InvestigationContextPayload[] = [];
  const submittedSignals: Array<{
    incidentId: string;
    investigationId: string;
  }> = [];
  const receivedSignals: Array<{
    incidentId: string;
    investigationId: string;
  }> = [];

  const fakeDispatch: SreAgentDispatchPort = {
    dispatch(ctx) {
      dispatchedContexts.push(ctx);
      return Promise.resolve();
    },
  };
  const fakeSignal: InvestigationWorkflowSignalPort = {
    submitInvestigation(input) {
      submittedSignals.push(input);
      return Promise.resolve();
    },
    reportReceived(input) {
      receivedSignals.push(input);
      return Promise.resolve();
    },
  };

  let app: INestApplication | undefined;
  let connection: Connection | undefined;

  try {
    const moduleRef = await Test.createTestingModule({
      imports: [CoreModule],
    })
      .overrideProvider(SRE_AGENT_DISPATCH_PORT)
      .useValue(fakeDispatch)
      .overrideProvider(INVESTIGATION_WORKFLOW_SIGNAL_PORT)
      .useValue(fakeSignal)
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();
    await app.listen(0, '127.0.0.1');
    const server = app.getHttpServer() as Server;
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    connection = app.get<Connection>(getConnectionToken());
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
      'phase3-e2e-admin',
      'InitialPassword!2026',
      'Phase3StrongPassword!2026',
    );

    // 1. Trigger a firing alert for edge-worker
    const whRes = await request(server)
      .post('/api/v1/monitoring/alerts/grafana')
      .set('Authorization', `Bearer ${env.webhookToken}`)
      .send({
        receiver: 'core-backend-webhook',
        status: 'firing',
        alerts: [
          {
            status: 'firing',
            labels: {
              alertname: 'edge-worker-oom',
              service_name: 'edge-worker',
              severity: 'critical',
            },
            annotations: { summary: 'OOM pressure on edge-worker' },
            startsAt: '2026-12-12T10:00:00Z',
            endsAt: '0001-01-01T00:00:00Z',
            fingerprint: 'p3e2efpworker00001',
          },
        ],
      })
      .expect(202);
    const incId = (whRes.body as { data: { affected_incident_ids: string[] } })
      .data.affected_incident_ids[0];
    assert.ok(incId);

    // 2. Confirm -> OPEN + REQUESTED run + outbox investigation.requested fact
    const confirmRes = await request(server)
      .post(`/api/v1/incidents/${incId}/confirm`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Investigating auto dispatch' })
      .expect(200);
    const confirmData = (
      confirmRes.body as {
        data: {
          status: string;
          investigation_runs: Array<{
            investigation_id: string;
            status: string;
          }>;
        };
      }
    ).data;
    assert.equal(confirmData.status, 'OPEN');
    assert.equal(confirmData.investigation_runs.length, 1);
    assert.equal(confirmData.investigation_runs[0].status, 'REQUESTED');
    const invId = confirmData.investigation_runs[0].investigation_id;

    // 3. Outbox relay picks up incidents.investigation.requested v1 -> signal.submitInvestigation
    if (submittedSignals.length === 0) {
      await app.get(OutboxRelayService).runOnce();
    }
    assert.ok(submittedSignals.length >= 1);
    assert.deepEqual(submittedSignals[0], {
      incidentId: incId,
      investigationId: invId,
    });

    // 4. Execute Restate workflow run() using fake ctx where dispatch runs & callback hits REST API
    const wf = app.get(IncidentInvestigationWorkflow);
    const fakeRestateCtx = {
      run: (_name: string, fn: () => Promise<unknown>) => fn(),
      set: () => undefined,
      get: () => Promise.resolve(null),
      promise: () => ({
        get: () => ({
          map: () => restate.RestatePromise.resolve('REPORT' as const),
        }),
      }),
      sleep: () => ({
        map: () =>
          restate.RestatePromise.resolve('TIMEOUT' as const).map(
            () => new Promise<'TIMEOUT'>(() => undefined) as never,
          ),
      }),
    } as unknown as restate.WorkflowContext;

    const wfOutcome = await wf.run(fakeRestateCtx, {
      incidentId: incId,
      investigationId: invId,
    });
    assert.equal(wfOutcome.status, 'COMPLETED');
    assert.equal(dispatchedContexts.length, 1);
    assert.equal(dispatchedContexts[0].investigation_id, invId);
    const workerAsset = dispatchedContexts[0].assets.find(
      (a) => a.asset_ref === 'workload:edge-worker',
    );
    assert.equal(workerAsset?.telemetry?.service_name, 'edge-worker');

    // Verify status moved to INVESTIGATING during workflow step 1
    const afterStart = await request(server)
      .get(`/api/v1/incidents/${incId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    assert.equal(
      (afterStart.body as { data: { status: string } }).data.status,
      'INVESTIGATING',
    );

    // 5. Wrong sre-agent Bearer token -> 401
    const reportBody = {
      investigation_id: invId,
      model: 'gemini-2.5-flash',
      graph_version: dispatchedContexts[0].graph_version,
      hypotheses: [
        {
          root_asset_ref: 'workload:edge-worker',
          confidence: 0.91,
          summary: 'Memory pressure on edge-worker',
          evidence_refs: ['get_rca_ranking:abc123'],
        },
      ],
      missing_data: [],
      checklist_draft: [
        {
          step_id: 'confirm-oom-limit-and-rss',
          title: 'Inspect RSS peak vs cgroup memory limit',
          runbook_ref: 'rb-oom-exit-137',
          risk: 'LOW',
        },
      ],
      cost: {
        tool_calls: 6,
        prompt_tokens: 450,
        completion_tokens: 180,
        wall_clock_ms: 1450,
      },
      generated_at: '2026-12-12T10:01:30Z',
    };

    await request(server)
      .post(`/api/v1/incidents/${incId}/investigations`)
      .set('Authorization', 'Bearer wrong-token-0000')
      .send(reportBody)
      .expect(401);

    // 6. Valid callback -> 201, COMPLETED run, and signals workflowSignal.reportReceived
    const cbRes = await request(server)
      .post(`/api/v1/incidents/${incId}/investigations`)
      .set('Authorization', `Bearer ${env.sreAgentToken}`)
      .send(reportBody)
      .expect(201);
    const cbRuns = (
      cbRes.body as {
        data: { investigation_runs: Array<{ status: string }> };
      }
    ).data.investigation_runs;
    assert.equal(cbRuns[0].status, 'COMPLETED');
    assert.deepEqual(receivedSignals, [
      { incidentId: incId, investigationId: invId },
    ]);

    // 7. SSE replay contains requested, started, and ready events
    const sseText = await readSseChunk(
      `${baseUrl}/api/v1/incidents/stream`,
      adminToken,
      '0',
    );
    assert.ok(sseText.includes('incident.investigation_requested'));
    assert.ok(sseText.includes('incident.investigation_started'));
    assert.ok(sseText.includes('incident.investigation_ready'));

    // 8. Resolved alert -> VERIFYING -> resolve -> close rejects late agent callback with 409 Conflict
    await request(server)
      .post('/api/v1/monitoring/alerts/grafana')
      .set('Authorization', `Bearer ${env.webhookToken}`)
      .send({
        receiver: 'core-backend-webhook',
        status: 'resolved',
        alerts: [
          {
            status: 'resolved',
            labels: {
              alertname: 'edge-worker-oom',
              service_name: 'edge-worker',
              severity: 'critical',
            },
            annotations: { summary: 'OOM pressure resolved on edge-worker' },
            startsAt: '2026-12-12T10:00:00Z',
            endsAt: '2026-12-12T10:02:00Z',
            fingerprint: 'p3e2efpworker00001',
          },
        ],
      })
      .expect(202);
    await request(server)
      .post(`/api/v1/incidents/${incId}/resolve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ resolution_summary: 'Fixed' })
      .expect(200);
    await request(server)
      .post(`/api/v1/incidents/${incId}/close`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ closure_note: 'Closed' })
      .expect(200);
    await request(server)
      .post(`/api/v1/incidents/${incId}/investigations`)
      .set('Authorization', `Bearer ${env.sreAgentToken}`)
      .send(reportBody)
      .expect(409);

    process.stdout.write(
      'PASS: Phase 3 Outbox -> Workflow -> Context -> Agent Callback -> SSE -> 409 Closed E2E verified.\n',
    );
  } finally {
    await connection?.dropDatabase();
    await app?.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
