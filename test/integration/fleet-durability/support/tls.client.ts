import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:https';

export interface TLSResult {
  status: number;
  body: unknown;
}

/** Only connect to local test TLS endpoints, with an explicit private CA. */
export async function tlsPost(
  endpoint: 'fleet' | 'ingress',
  path: string,
  body: unknown,
  bearer?: string,
): Promise<TLSResult> {
  const caFile =
    process.env[
      endpoint === 'fleet'
        ? 'DURABILITY_FLEET_CA_FILE'
        : 'DURABILITY_INGRESS_CA_FILE'
    ];
  assert(caFile, `Missing ${endpoint} CA path`);
  const ca = readFileSync(caFile);
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: endpoint === 'fleet' ? 38081 : 34319,
        path,
        method: 'POST',
        ca,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1_048_576) res.destroy(new Error('Response too large'));
          else chunks.push(chunk);
        });
        res.on('error', () => reject(new Error('Test TLS response failed')));
        res.on('end', () => {
          let parsed: unknown;
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            parsed = text ? JSON.parse(text) : null;
          } catch {
            parsed = null;
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    const deadline = setTimeout(
      () => req.destroy(new Error('Test TLS deadline exceeded')),
      20_000,
    );
    req.on('close', () => clearTimeout(deadline));
    req.on('error', () => reject(new Error('Test TLS request failed')));
    req.end(payload);
  });
}
