import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Connection } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';
import { CoreModule } from '@/app/core.module';
import { APPLICATION_MONGO_MIGRATIONS } from '@/app/commands/mongo-migrations.registry';
import { seedSreDemoTopology } from '@/app/commands/seed-sre-demo-topology';
import { UserProvisioningService } from '@modules/iam/application/user-provisioning.service';
import { API_PREFIX } from '@platform/http';
import { resolveMongoTestConfig } from './mongodb-test-config';

function prepareTestEnv(): string {
  const mongo = resolveMongoTestConfig();
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const webhookToken =
    process.env.MONITORING_GRAFANA_WEBHOOK_TOKEN ??
    'slice1-e2e-grafana-webhook-token-01';

  delete process.env.FLEET_ENROLLMENT_EVENT_KEY;
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = mongo.uri;
  process.env.MONGODB_DB_NAME = mongo.dbName;
  process.env.IAM_JWT_PRIVATE_KEY = privateKey;
  process.env.IAM_JWT_PUBLIC_KEY = publicKey;
  process.env.IAM_BOOTSTRAP_USER_ID = '00000000-0000-4000-8000-000000000099';
  process.env.IAM_BOOTSTRAP_USERNAME = 'slice1-e2e-admin';
  process.env.IAM_BOOTSTRAP_EMAIL = 'slice1-e2e@example.test';
  process.env.IAM_BOOTSTRAP_PASSWORD = 'InitialPassword!2026';
  process.env.MONITORING_GRAFANA_WEBHOOK_TOKEN = webhookToken;
  process.env.RESTATE_HOST_ENABLED = 'false';
  process.env.FLEET_UNLINK_API_ENABLED = 'false';
  process.env.TICKET_API_ENABLED = 'false';

  return webhookToken;
}

async function main(): Promise<void> {
  const webhookToken = prepareTestEnv();
  const moduleRef = await Test.createTestingModule({
    imports: [CoreModule],
  }).compile();

  const app: INestApplication = moduleRef.createNestApplication();
  app.setGlobalPrefix(API_PREFIX);
  await app.init();

  const connection = app.get<Connection>(getConnectionToken());

  try {
    await connection.dropDatabase();
    for (const migration of APPLICATION_MONGO_MIGRATIONS) {
      await migration.up(connection);
    }

    // Run seed twice to prove idempotency
    await seedSreDemoTopology(connection);
    await seedSreDemoTopology(connection);

    const provisioning = app.get(UserProvisioningService, { strict: false });
    await provisioning.bootstrapInitialAdmin({
      userId: process.env.IAM_BOOTSTRAP_USER_ID,
      username: process.env.IAM_BOOTSTRAP_USERNAME,
      email: process.env.IAM_BOOTSTRAP_EMAIL,
      initialPassword: process.env.IAM_BOOTSTRAP_PASSWORD,
    });

    const server = app.getHttpServer() as Server;
    const initialLogin = await request(server)
      .post('/api/v1/auth/login')
      .send({
        identifier: 'slice1-e2e-admin',
        password: 'InitialPassword!2026',
      })
      .expect(200);

    const initialData = (
      initialLogin.body as {
        data: { access_token: string; must_change_password?: boolean };
      }
    ).data;
    let adminAccessToken = initialData.access_token;

    if (initialData.must_change_password) {
      await request(server)
        .post('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          current_password: 'InitialPassword!2026',
          new_password: 'UpdatedPassword!2026',
        })
        .expect(200);

      const secondLogin = await request(server)
        .post('/api/v1/auth/login')
        .send({
          identifier: 'slice1-e2e-admin',
          password: 'UpdatedPassword!2026',
        })
        .expect(200);
      adminAccessToken = (
        secondLogin.body as { data: { access_token: string } }
      ).data.access_token;
    }

    // 1. Asset Graph snapshot (asset:read -> 200, no COOLING)
    const graphRes = await request(server)
      .get('/api/v1/asset-graph')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .expect(200);

    const snapshot = (
      graphRes.body as {
        data: {
          graph_version: string;
          node_count: number;
          edge_count: number;
          nodes: Array<{ ref: string; asset_type: string | null }>;
        };
      }
    ).data;

    assert.match(snapshot.graph_version, /^agv1_[a-f0-9]{16}$/);
    assert.equal(snapshot.node_count, 11);
    assert.equal(snapshot.edge_count, 15);
    assert.equal(
      snapshot.nodes.some((node) => node.asset_type === 'COOLING'),
      false,
    );

    // 2. Blast radius for PDU Rack A1 (depth=2)
    const blastRes = await request(server)
      .get('/api/v1/asset-graph/assets/asset:pdu-rack-a1/blast-radius?depth=2')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .expect(200);

    const impacted = new Map(
      (
        blastRes.body as {
          data: {
            impacted: Array<{ asset_ref: string; distance: number }>;
          };
        }
      ).data.impacted.map((item) => [item.asset_ref, item.distance]),
    );
    assert.equal(impacted.get('rack:rack-a1'), 1);
    assert.equal(impacted.get('asset:node-host-win01'), 1);
    assert.equal(impacted.get('asset:node-sim-02'), 1);
    assert.equal(impacted.get('workload:edge-gateway'), 2);
    assert.equal(impacted.get('workload:edge-worker'), 2);

    // 3. Relation mutation + idempotency (asset:manage -> 201 -> 201 -> 200)
    const createPayload = {
      src_asset_ref: 'asset:node-sim-03',
      dst_asset_ref: 'asset:pdu-rack-a1',
      kind: 'powered_by',
      weight: 1.0,
    };
    const createdRes = await request(server)
      .post('/api/v1/asset-graph/relations')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .set('Idempotency-Key', 'e2e-rel-1')
      .send(createPayload)
      .expect(201);
    const relationId = (createdRes.body as { data: { id: string } }).data.id;

    const replayRes = await request(server)
      .post('/api/v1/asset-graph/relations')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .set('Idempotency-Key', 'e2e-rel-1')
      .send(createPayload)
      .expect(201);
    assert.equal(
      (replayRes.body as { data: { id: string } }).data.id,
      relationId,
    );

    await request(server)
      .delete(`/api/v1/asset-graph/relations/${relationId}`)
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .expect(200);

    // 4. Grafana webhook auth, linking, dedup, resolution, and monitoring:read list
    const firingPayload = {
      receiver: 'ar-imms-core-webhook',
      status: 'firing',
      alerts: [
        {
          status: 'firing',
          fingerprint: 'e2e-fp-worker',
          startsAt: '2026-12-12T08:45:00Z',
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
          fingerprint: 'e2e-fp-ghost',
          startsAt: '2026-12-12T08:45:00Z',
          endsAt: '0001-01-01T00:00:00Z',
          labels: {
            alertname: 'HostCpuHigh',
            host_name: 'ghost-node-99',
            severity: 'critical',
            signal_class: 'metric',
          },
        },
      ],
    };

    await request(server)
      .post('/api/v1/monitoring/alerts/grafana')
      .send(firingPayload)
      .expect(401);

    await request(server)
      .post('/api/v1/monitoring/alerts/grafana')
      .set('Authorization', 'Bearer invalid-token-value')
      .send(firingPayload)
      .expect(401);

    const ingest1 = await request(server)
      .post('/api/v1/monitoring/alerts/grafana')
      .set('Authorization', `Bearer ${webhookToken}`)
      .send(firingPayload)
      .expect(202);
    const ingest1Data = (
      ingest1.body as {
        data: {
          received: number;
          deduplicated: number;
          linked: number;
          unresolved: number;
          affected_incident_ids: string[];
        };
      }
    ).data;
    assert.equal(ingest1Data.received, 2);
    assert.equal(ingest1Data.deduplicated, 0);
    assert.equal(ingest1Data.linked, 1);
    assert.equal(ingest1Data.unresolved, 1);
    assert.equal(ingest1Data.affected_incident_ids.length, 2);

    const ingestDup = await request(server)
      .post('/api/v1/monitoring/alerts/grafana')
      .set('Authorization', `Bearer ${webhookToken}`)
      .send({
        receiver: 'ar-imms-core-webhook',
        status: 'firing',
        alerts: [firingPayload.alerts[0]],
      })
      .expect(202);
    assert.equal(
      (ingestDup.body as { data: { deduplicated: number } }).data.deduplicated,
      1,
    );

    await request(server)
      .post('/api/v1/monitoring/alerts/grafana')
      .set('Authorization', `Bearer ${webhookToken}`)
      .send({
        receiver: 'ar-imms-core-webhook',
        status: 'resolved',
        alerts: firingPayload.alerts.map((alert) => ({
          ...alert,
          status: 'resolved',
          endsAt: '2026-12-12T08:46:00Z',
        })),
      })
      .expect(202);

    const listRes = await request(server)
      .get('/api/v1/monitoring/alerts?status=resolved')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .expect(200);

    const items = (
      listRes.body as {
        data: Array<{
          fingerprint: string;
          asset_ref: string | null;
          link_status: string;
          occurrence_count: number;
          status: string;
        }>;
      }
    ).data;

    const byFp = new Map(items.map((item) => [item.fingerprint, item]));
    const workerAlert = byFp.get('e2e-fp-worker');
    const ghostAlert = byFp.get('e2e-fp-ghost');
    assert.equal(workerAlert?.asset_ref, 'workload:edge-worker');
    assert.equal(workerAlert?.link_status, 'LINKED');
    assert.equal(workerAlert?.occurrence_count, 3);
    assert.equal(workerAlert?.status, 'resolved');
    assert.equal(ghostAlert?.asset_ref, null);
    assert.equal(ghostAlert?.link_status, 'UNRESOLVED');
    assert.equal(ghostAlert?.occurrence_count, 2);
    assert.equal(ghostAlert?.status, 'resolved');

    console.log(
      'PASS: Asset Graph & Monitoring HTTP+JWT+MongoDB E2E verified.',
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
