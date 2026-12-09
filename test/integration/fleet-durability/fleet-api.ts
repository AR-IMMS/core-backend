import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { isRecord } from './contracts/fleet-lifecycle.contract';
import { assertIsolatedDeployment } from './support/isolation';
import { CORE_API, requestJson } from './support/invocation.client';
import { runSuite, scenario } from './support/runner';
import {
  createPlacedNode,
  invite,
  enroll,
  type Enrollment,
} from './support/enrollment.fixture';
import { attach } from './support/fault.driver';
import { withFleetDatabase } from './support/durability.assertions';
import {
  assertPair,
  assertInvitation,
  nodeSnapshot,
} from './support/technical.assertions';
import {
  until,
  requireIsolatedPort,
  docker,
  isolatedContainer,
  waitRestate,
} from './support/docker.driver';

const ingress = 'http://127.0.0.1:38000';
function record(value: unknown): Record<string, unknown> {
  assert(isRecord(value));
  return value;
}
function text(value: unknown): string {
  assert(typeof value === 'string' && value.length > 0);
  return value;
}
function envelope(event: unknown, key: string) {
  const payload = Buffer.from(JSON.stringify(event)).toString('base64url');
  return {
    payload,
    signature: createHmac('sha256', Buffer.from(key, 'hex'))
      .update(`fleet-enrollment-v1:${payload}`)
      .digest('hex'),
  };
}
async function eventPost(body: unknown, status: number) {
  return requestJson(`${ingress}/FleetEnrollmentEventIngress/accept`, status, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
async function main() {
  assert.equal(process.env.DURABILITY_TEST_ENABLED, 'true');
  assert.equal(process.env.DURABILITY_FLEET_API_ENABLED, 'true');
  const token = text(process.env.DURABILITY_CORE_TOKEN);
  const limited = text(process.env.DURABILITY_READONLY_TOKEN);
  const key = text(process.env.FLEET_ENROLLMENT_EVENT_KEY);
  assert(/^[a-f0-9]{64}$/i.test(key));
  assertIsolatedDeployment();
  requireIsolatedPort('fleet-manager', 18081, 38081);
  const api = async (
    path: string,
    status = 200,
    init: RequestInit = {},
    bearer = token,
  ) => {
    const headers = new Headers(init.headers);
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);
    headers.set('Content-Type', 'application/json');
    return record(
      await requestJson(`${CORE_API}/fleet/${path}`, status, {
        ...init,
        headers,
      }),
    );
  };
  const read = async (path: string) => record((await api(path)).data);
  const waitBound = async (enrollment: Enrollment) => {
    await until(
      'automatic enrollment binding',
      async () =>
        (await read(`invitations/${enrollment.invitationId}`)).status ===
        'BOUND',
      120_000,
    );
    return `fleet:${enrollment.invitationId}`;
  };
  const conn = mongoose.createConnection(
    'mongodb://127.0.0.1:37017/ar_imms_core_durability_test?directConnection=true',
    { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 5000 },
  );
  try {
    await conn.asPromise();
    const core = conn.db;
    assert(core?.databaseName === 'ar_imms_core_durability_test');
    await withFleetDatabase(async (fleet) => {
      await scenario(
        'security: anonymous, limited principal, malformed and private ingress',
        async () => {
          for (const [path, method] of [
            ['invitations', 'POST'],
            ['invitations/missing', 'GET'],
            ['agents', 'GET'],
            ['agents/00000000-0000-4000-8000-000000000000', 'GET'],
            ['asset-associations', 'GET'],
            ['asset-associations/fleet:missing', 'GET'],
            ['asset-associations/fleet:missing/unlink', 'POST'],
            [`operations/${'0'.repeat(64)}`, 'GET'],
          ]) {
            const init = {
              method,
              ...(method === 'POST'
                ? { body: JSON.stringify({ node_id: randomUUID() }) }
                : {}),
            };
            await api(path, 401, init, '');
            await api(path, 403, init, limited);
          }
          await api('agents?limit=51', 400);
          await api('asset-associations?association_status=UNKNOWN', 400);
          await api('operations/invalid', 400);
          await api('agents/invalid', 400);
          await api('asset-associations/fleet:missing', 404);
          await api('agents/00000000-0000-4000-8000-000000000000', 404);
          await api('invitations/missing', 404);
          await api(`operations/${'0'.repeat(64)}`, 404);
          await eventPost({ payload: 'e30', signature: '0'.repeat(64) }, 403);
          await requestJson(
            `${ingress}/FleetEnrollmentEvents/onEnrollmentCompleted`,
            400,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: '{}',
            },
          );
          await requestJson(
            `${ingress}/FleetOperationSubmission/${'0'.repeat(64)}/submit`,
            403,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: '{}',
            },
          );
        },
      );
      const node = await createPlacedNode(token);
      const primary = await invite(token, node);
      const pending = await invite(token, node);
      assert(
        !('invitation_token' in (await read(`invitations/${primary.id}`))),
      );
      let enrollment: Enrollment;
      await scenario(
        'enrollment while Restate unavailable: committed outbox then delivery',
        async () => {
          const id = isolatedContainer('restate');
          docker(['stop', id], 60_000);
          try {
            enrollment = await enroll(node, primary);
            const item = await fleet
              .collection<{ _id: string; delivered_at?: Date }>(
                'identity_enrollment_outbox',
              )
              .findOne({ _id: `enrollment:${primary.id}` });
            assert(item && !item.delivered_at);
            assert.equal(
              await core
                .collection('agent_management_fleet_bindings')
                .countDocuments({ bindingId: `fleet:${primary.id}` }),
              0,
            );
          } finally {
            docker(['start', id], 60_000);
            await waitRestate();
          }
        },
      );
      const first = enrollment!;
      const bindingId = await waitBound(first);
      const outbox = fleet.collection<{
        _id: string;
        event: unknown;
        delivered_at?: Date;
        invocation_id?: string;
      }>('identity_enrollment_outbox');
      await until('event durable acceptance', async () =>
        Boolean(
          (await outbox.findOne({ _id: `enrollment:${primary.id}` }))
            ?.delivered_at,
        ),
      );
      const event = record(
        (await outbox.findOne({ _id: `enrollment:${primary.id}` }))?.event,
      );
      assert.equal(event.schema_version, 2);
      assert.equal(record(event.data).fleet_binding_id, first.enrollmentId);
      const rawEvent = {
        ...event,
        occurred_at: new Date(
          text(
            event.occurred_at instanceof Date
              ? event.occurred_at.toISOString()
              : event.occurred_at,
          ),
        ).toISOString(),
      };
      const signed = envelope(rawEvent, key);
      const replayEvent = async (expected: string) => {
        const receipt = record(await eventPost(signed, 200));
        const result = record(await attach(text(receipt.invocationId)));
        assert.equal(result.outcome, expected);
      };
      const audit = {
        'fact.resource.id': bindingId,
        'fact.resource.sequence': 1,
      };
      await scenario('automatic binding and all resource reads', async () => {
        const binding = await read(`asset-associations/${bindingId}`);
        assert.equal(binding.association_status, 'ACTIVE');
        const installation = await read(`agents/${first.agentId}`);
        assert.equal(
          record(installation.asset_association).asset_association_id,
          bindingId,
        );
        assert.equal(record(installation.node).id, node);
        for (const path of [
          `agents?node_id=${node}&trust_status=ACTIVE&limit=1`,
          `asset-associations?node_id=${node}&association_status=ACTIVE&limit=1`,
        ]) {
          const page = await api(path);
          assert(Array.isArray(page.data) && page.data.length === 1);
          assert.equal(record(page.pagination).type, 'cursor');
        }
        assert.equal(
          await core.collection('platform_event_outbox').countDocuments(audit),
          1,
        );
        await replayEvent('BOUND');
        await replayEvent('BOUND');
        await assertPair(fleet, first, 'ACTIVE');
      });
      await scenario(
        'public unlink: concurrent duplicates, status, audit and exact credential revocation',
        async () => {
          const replies = await Promise.all(
            Array.from({ length: 4 }, () =>
              api(`asset-associations/${bindingId}/unlink`, 202, {
                method: 'POST',
              }),
            ),
          );
          const op = text(record(replies[0].data).operation_id);
          for (const reply of replies)
            assert.equal(record(reply.data).operation_id, op);
          await until(
            'public unlink completion',
            async () => (await read(`operations/${op}`)).status === 'COMPLETED',
            120_000,
          );
          assert.equal(
            (await read(`asset-associations/${bindingId}`)).association_status,
            'REVOKED',
          );
          assert.equal(
            (await read(`invitations/${primary.id}`)).status,
            'REVOKED',
          );
          assert.equal(
            (await read(`agents/${first.agentId}`)).trust_status,
            'REVOKED',
          );
          await assertPair(fleet, first, 'REVOKED');
          await assertInvitation(fleet, pending, 'CANCELLED');
          assert.equal(
            await core.collection('platform_event_outbox').countDocuments({
              'fact.resource.id': bindingId,
              'fact.resource.sequence': 2,
            }),
            1,
          );
          const unlink = await core
            .collection<{ fact: { event_id: string } }>('platform_event_outbox')
            .findOne({
              'fact.resource.id': bindingId,
              'fact.resource.sequence': 2,
            });
          assert(unlink);
          await until(
            'unlink audit delivered',
            async () =>
              (await core
                .collection('audit_records')
                .countDocuments({ eventId: unlink.fact.event_id })) === 1,
          );
          const replacement = await enroll(
            node,
            await invite(token, node, first.agentId),
            first.agentId,
          );
          const replacementBinding = await waitBound(replacement);
          const before = await nodeSnapshot(fleet, node);
          await replayEvent('HISTORICAL');
          const duplicate = await api(
            `asset-associations/${bindingId}/unlink`,
            202,
            {
              method: 'POST',
            },
          );
          assert.equal(record(duplicate.data).operation_id, op);
          assert.deepEqual(await nodeSnapshot(fleet, node), before);
          assert.equal(
            (await read(`asset-associations/${replacementBinding}`))
              .association_status,
            'ACTIVE',
          );
          await assertPair(fleet, replacement, 'ACTIVE');
          assert.equal(
            await core
              .collection('platform_event_outbox')
              .countDocuments(audit),
            1,
          );
          const page = await api(`asset-associations?node_id=${node}&limit=1`);
          assert(Array.isArray(page.data) && page.data.length === 1);
          const cursor = text(record(page.pagination).next_cursor);
          const second = await api(
            `asset-associations?node_id=${node}&limit=1&cursor=${encodeURIComponent(cursor)}`,
          );
          assert(Array.isArray(second.data) && second.data.length === 1);
          assert.notEqual(
            record(page.data[0]).asset_association_id,
            record(second.data[0]).asset_association_id,
          );
        },
      );
    });
  } finally {
    await conn.close();
  }
}
runSuite('D04/D02 real Fleet API', main);
