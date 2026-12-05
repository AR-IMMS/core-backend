import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

interface Probe {
  check(): Promise<void>;
  revoked(): Promise<void>;
  close(): void;
}

/** Run the Fleet repository's real native OpAMP protocol probe. Token via stdin only. */
export async function openProbe(token: string): Promise<Probe> {
  const executable = process.env.DURABILITY_OPAMP_PROBE;
  assert(
    executable,
    'DURABILITY_OPAMP_PROBE must point to the built probe executable',
  );
  const child = spawn(executable, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, DURABILITY_CORE_TOKEN: undefined },
  });
  child.stderr.resume(); // Never relay potentially sensitive diagnostics.
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const iterator = lines[Symbol.asyncIterator]();
  let failed = false;
  child.on('error', () => {
    failed = true;
    lines.close();
  });
  child.stdin.on('error', () => {
    failed = true;
    lines.close();
  });
  function close(): void {
    child.stdin.destroy();
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  async function expectLine(expected: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        iterator.next(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('OpAMP probe timeout')),
            15_000,
          );
        }),
      ]);
      assert(
        !failed && !result.done && result.value === expected,
        `OpAMP probe expected ${expected}`,
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  try {
    child.stdin.write(`${JSON.stringify({ token })}\n`);
    await expectLine('READY');
    return {
      async check() {
        child.stdin.write('CHECK\n');
        await expectLine('ACTIVE');
      },
      async revoked() {
        child.stdin.write('REVOKED\n');
        await expectLine('REJECTED');
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
