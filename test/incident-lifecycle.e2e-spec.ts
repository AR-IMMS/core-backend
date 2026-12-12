import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

describe('Incident Correlation, SSE & Lifecycle E2E with IAM JWT and MongoDB', () => {
  test('runs Phase 2 HTTP, RBAC JWT, SSE, Recovery Watcher, and lifecycle coverage in Node', () => {
    const runnerPath = resolve(__dirname, 'incident-lifecycle.integration.ts');
    const result = spawnSync(
      process.execPath,
      [
        '-r',
        require.resolve('ts-node/register'),
        '-r',
        require.resolve('tsconfig-paths/register'),
        runnerPath,
      ],
      {
        cwd: resolve(__dirname, '..'),
        encoding: 'utf8',
        env: {
          ...process.env,
          NODE_ENV: 'test',
          MONITORING_GRAFANA_WEBHOOK_TOKEN:
            'phase2-e2e-grafana-webhook-token-01',
          MONITORING_SRE_AGENT_TOKEN: 'phase2-e2e-sre-agent-token-01',
          RESTATE_HOST_ENABLED: 'false',
          FLEET_UNLINK_API_ENABLED: 'false',
          TICKET_API_ENABLED: 'false',
          TS_NODE_TRANSPILE_ONLY: 'true',
          TS_NODE_COMPILER_OPTIONS:
            '{"module":"NodeNext","moduleResolution":"NodeNext"}',
        },
      },
    );

    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    expect(result.status).toBe(0);
  }, 60_000);
});
