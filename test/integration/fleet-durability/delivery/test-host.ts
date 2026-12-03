import * as restate from '@restatedev/restate-sdk';
import { fleetLifecycleTestHandler } from './lifecycle-test.handler';

/** Fail closed: this entrypoint is never imported by the Core application. */
async function main(): Promise<void> {
  if (process.env.DURABILITY_TEST_ENABLED !== 'true') {
    throw new Error('Explicit durability test activation is required');
  }
  const keys = (process.env.RESTATE_IDENTITY_KEYS ?? '')
    .split(',')
    .map((key) => key.trim());
  if (keys.some((key) => !/^publickeyv1_[A-Za-z0-9]+$/.test(key))) {
    throw new Error('Valid Restate identity keys are required');
  }
  await restate.serve({
    services: [fleetLifecycleTestHandler],
    identityKeys: keys,
    port: 19080,
  });
}

void main().catch(() => {
  console.error('Durability test host startup failed');
  process.exitCode = 1;
});
