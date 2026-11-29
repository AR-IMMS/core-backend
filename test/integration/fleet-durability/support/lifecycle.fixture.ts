import assert from 'node:assert/strict';
import { isRecord } from '../contracts/fleet-lifecycle.contract';
import { CORE_API, requestJson } from './invocation.client';

/** Register a fresh unplaced Node through the real authenticated Core API. */
export async function createEmptyNode(
  token: string,
  runId: string,
): Promise<string> {
  const name = `fm11-ta1-${runId}`;
  const headers = { Authorization: `Bearer ${token}` };
  const body = await requestJson(`${CORE_API}/asset-topology/assets`, 201, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, asset_type: 'NODE' }),
  });
  assert(isRecord(body) && isRecord(body.data));
  const nodeId = body.data.id;
  assert(typeof nodeId === 'string' && nodeId.length > 0);
  const actual = await requestJson(
    `${CORE_API}/asset-topology/assets/${encodeURIComponent(nodeId)}`,
    200,
    { headers },
  );
  assert(isRecord(actual) && isRecord(actual.data));
  assert.equal(actual.data.id, nodeId);
  assert.equal(actual.data.name, name);
  assert.equal(actual.data.asset_type, 'NODE');
  assert.equal(actual.data.lifecycle_state, 'ACTIVE');
  assert.equal(actual.data.current_placement, null);
  return nodeId;
}
