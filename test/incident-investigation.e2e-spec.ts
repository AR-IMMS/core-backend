import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { resolve } from 'node:path';

describe('Incident Auto-Investigation Outbox, Workflow & Agent Callback E2E', () => {
  test('verifies Confirm -> Outbox -> Workflow -> Agent Callback -> SSE -> 409 Closed', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const runnerPath = resolve(
      __dirname,
      'incident-investigation.integration.ts',
    );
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
          NATS_URL: '',
          IAM_JWT_PRIVATE_KEY: privateKey,
          IAM_JWT_PUBLIC_KEY: publicKey,
          MONITORING_GRAFANA_WEBHOOK_TOKEN:
            'phase3-e2e-grafana-webhook-token-01',
          MONITORING_SRE_AGENT_TOKEN: 'phase3-e2e-sre-agent-token-01',
          INCIDENT_AUTO_INVESTIGATION_ENABLED: 'true',
          SRE_AGENT_BASE_URL: 'http://sre-agent.test:8090',
          SRE_AGENT_DISPATCH_TOKEN: 'phase3-e2e-dispatch-token-01',
          INCIDENT_INVESTIGATION_SUBMISSION_KEY:
            'phase3-e2e-submission-hmac-key-0123456',
          INCIDENT_INVESTIGATION_TIMEOUT_SECONDS: '30',
          RESTATE_HOST_ENABLED: 'false',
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
