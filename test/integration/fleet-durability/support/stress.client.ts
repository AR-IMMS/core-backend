import assert from 'node:assert/strict';

export interface Outcome {
  status: number;
  body: unknown;
  elapsedMs: number;
}

/** Observe both legal race outcomes; transport errors never count as conflicts. */
export async function call(
  handler: 'closeGate' | 'unlink' | 'completeGate',
  request: unknown,
): Promise<Outcome> {
  const start = performance.now();
  const response = await fetch(
    `http://127.0.0.1:38000/FleetLifecycleTest/${handler}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(60_000),
      redirect: 'error',
    },
  );
  const body: unknown = await response.json();
  assert(
    response.status === 200 ||
      (response.status === 409 &&
        response.headers.get('x-restate-error-source') === 'invocation'),
    `Unexpected race result HTTP ${response.status}`,
  );
  return {
    status: response.status,
    body,
    elapsedMs: performance.now() - start,
  };
}

/** Settle every submitted call before inspecting or reporting the batch. */
export async function settle<T>(tasks: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(tasks);
  assert(
    results.every((result) => result.status === 'fulfilled'),
    'At least one concurrent request failed',
  );
  return results.map((result) => {
    assert(result.status === 'fulfilled');
    return result.value;
  });
}

export function latency(outcomes: Outcome[]): string {
  const values = outcomes.map((o) => o.elapsedMs).sort((a, b) => a - b);
  const percentile = (p: number) =>
    Math.round(values[Math.max(0, Math.ceil(p * values.length) - 1)] ?? 0);
  return `calls=${values.length} p50=${percentile(0.5)}ms p95=${percentile(0.95)}ms p99=${percentile(0.99)}ms`;
}
