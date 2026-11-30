import { AssertionError } from 'node:assert';
import { assertIsolatedDeployment } from './isolation';
import { assertPrivateIngress, verifyRegistration } from './invocation.client';

/** Only permit tests against the explicitly enabled, isolated stack. */
export async function preflight(): Promise<string> {
  if (process.env.DURABILITY_TEST_ENABLED !== 'true') {
    throw new Error('Explicit durability test activation is required');
  }
  const token = process.env.DURABILITY_CORE_TOKEN;
  if (!token?.trim()) throw new Error('DURABILITY_CORE_TOKEN is required');
  assertIsolatedDeployment();
  await verifyRegistration();
  await assertPrivateIngress();
  return token;
}

/** Report the scenario and local source position, never arbitrary remote data. */
export async function scenario(name: string, test: () => void | Promise<void>) {
  console.log(`RUN: ${name}`);
  await test();
  console.log(`PASS: ${name}`);
}

function report(error: unknown): void {
  if (!(error instanceof Error)) return;
  // HTTP statuses and numeric assertion values are safe to report. Never dump
  // assertion objects, raw remote response bodies, arbitrary messages or headers.
  if (/^Expected HTTP \d+, got \d+$/.test(error.message)) {
    console.error(error.message);
  }
  if (error.message === 'Timed out: audit delivery') {
    console.error(error.message);
  }
  if (
    error instanceof AssertionError &&
    typeof error.actual === 'number' &&
    typeof error.expected === 'number'
  ) {
    console.error(
      `Numeric assertion failed: actual=${error.actual}, expected=${error.expected}`,
    );
  }
  const location = error.stack?.match(
    /(?:fleet-durability[/\\])([\w/\\.-]+\.ts:\d+:\d+)/,
  );
  if (location) console.error(`Location: ${location[1]}`);
}

/** Diagnostics intentionally exclude arbitrary remote errors and request bodies. */
export function runSuite(name: string, run: () => Promise<void>): void {
  void run().then(
    () => console.log(`${name} PASS`),
    (error: unknown) => {
      report(error);
      console.error(
        `${name} FAILED; inspect last RUN and fixture IDs. Do not reopen uncertain gates.`,
      );
      process.exitCode = 1;
    },
  );
}
