import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const PROJECT = 'ar-imms-durability';

/** Inspect only selected Docker metadata; never dump container environment. */
function docker(args: string[]): string {
  try {
    return execFileSync('docker', args, {
      encoding: 'utf8',
      timeout: 10_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new Error('Docker isolation inspection failed');
  }
}

function container(service: string): string {
  const id = docker([
    'ps',
    '--filter',
    `label=com.docker.compose.project=${PROJECT}`,
    '--filter',
    `label=com.docker.compose.service=${service}`,
    '--format',
    '{{.ID}}',
  ]);
  assert(/^[a-f0-9]{12,64}$/.test(id), `Expected one isolated ${service}`);
  return id;
}

function inspect(id: string, template: string): string {
  return docker(['inspect', '--format', template, id]);
}

function assertPort(id: string, port: number, hostPort: number): void {
  assert.equal(docker(['port', id, `${port}/tcp`]), `127.0.0.1:${hostPort}`);
}

function assertEnv(id: string, setting: string): void {
  const value = inspect(
    id,
    `{{range .Config.Env}}{{if eq . ${JSON.stringify(setting)}}}{{println .}}{{end}}{{end}}`,
  );
  assert.equal(value, setting, 'Unexpected isolated deployment configuration');
}

function assertVolume(id: string, target: string, name: string): void {
  const volume = inspect(
    id,
    `{{range .Mounts}}{{if eq .Destination ${JSON.stringify(target)}}}{{.Name}}{{end}}{{end}}`,
  );
  assert.equal(volume, `${PROJECT}_${name}`, 'Unexpected persistent volume');
}

/** Fail before mutating any asset or gate if the real stack is not isolated. */
export function assertIsolatedDeployment(): void {
  const core = container('core-backend');
  const fleet = container('fleet-manager');
  const mongo = container('mongodb');
  const restate = container('restate');
  const caller = container('fleet-durability-caller');
  assertPort(core, 8080, 38080);
  assertPort(mongo, 27017, 37017);
  assertPort(restate, 8080, 38000);
  assertPort(restate, 9070, 39070);
  assertEnv(core, 'MONGODB_DB_NAME=ar_imms_core_durability_test');
  assertEnv(fleet, 'FLEET_MONGODB_DATABASE=ar_imms_fleet_durability_test');
  assertEnv(restate, 'RESTATE_NODE_NAME=ar-imms-durability-01');
  assertEnv(caller, 'DURABILITY_TEST_ENABLED=true');
  assertVolume(mongo, '/data/db', 'mongodb-data');
  assertVolume(mongo, '/data/configdb', 'mongodb-config-data');
  assertVolume(restate, '/restate-data', 'restate-data');
  assert.equal(
    docker(['port', caller]),
    '',
    'Test caller must not publish ports',
  );
}
