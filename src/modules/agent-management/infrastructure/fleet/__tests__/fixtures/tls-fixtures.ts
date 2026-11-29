import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface Identity {
  cert: string;
  key: string;
}

export interface TlsFixtures {
  fleetCA: string;
  clientCA: string;
  otherCA: string;
  server: Identity;
  wrongHost: Identity;
  client: Identity;
  untrustedClient: Identity;
  cleanup(): void;
}

/** Creates isolated, short-lived test identities without modifying OS trust. */
export function createTlsFixtures(): TlsFixtures {
  const dir = mkdtempSync(join(tmpdir(), 'ar-imms-core-tls-'));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  const run = (...args: string[]) =>
    execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  const read = (name: string) => readFileSync(join(dir, name), 'utf8');

  function root(name: string): string {
    run(
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-sha256',
      '-days',
      '2',
      '-subj',
      `/CN=${name}`,
      '-keyout',
      `${name}.key`,
      '-out',
      `${name}.crt`,
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-addext',
      'keyUsage=critical,keyCertSign,cRLSign',
    );
    return read(`${name}.crt`);
  }

  function leaf(
    name: string,
    issuer: string,
    usage: 'serverAuth' | 'clientAuth',
    san?: string,
  ): Identity {
    run(
      'req',
      '-new',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      `/CN=${name}`,
      '-keyout',
      `${name}.key`,
      '-out',
      `${name}.csr`,
    );
    writeFileSync(
      join(dir, `${name}.ext`),
      [
        'basicConstraints=critical,CA:FALSE',
        'keyUsage=critical,digitalSignature,keyEncipherment',
        `extendedKeyUsage=${usage}`,
        ...(san ? [`subjectAltName=${san}`] : []),
      ].join('\n') + '\n',
    );
    run(
      'x509',
      '-req',
      '-in',
      `${name}.csr`,
      '-CA',
      `${issuer}.crt`,
      '-CAkey',
      `${issuer}.key`,
      '-CAcreateserial',
      '-days',
      '1',
      '-sha256',
      '-extfile',
      `${name}.ext`,
      '-out',
      `${name}.crt`,
    );
    return { cert: read(`${name}.crt`), key: read(`${name}.key`) };
  }

  try {
    const fleetCA = root('fleet-test-ca');
    const clientCA = root('client-test-ca');
    const otherCA = root('other-test-ca');
    return {
      fleetCA,
      clientCA,
      otherCA,
      server: leaf(
        'fleet-server',
        'fleet-test-ca',
        'serverAuth',
        'IP:127.0.0.1',
      ),
      wrongHost: leaf(
        'wrong-host',
        'fleet-test-ca',
        'serverAuth',
        'DNS:wrong.example.test',
      ),
      client: leaf('core-client', 'client-test-ca', 'clientAuth'),
      untrustedClient: leaf('untrusted-client', 'other-test-ca', 'clientAuth'),
      cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
