import assert from 'node:assert/strict';
import { docker, isolatedContainer } from './docker.driver';

/** Probe the private h2 endpoint from the isolated caller network, not ingress. */
export function assertIdentityRejection(): void {
  const script = `
const h2 = require('node:http2');
const { generateKeyPairSync, sign } = require('node:crypto');
const path = '/invoke/FleetIdentityLifecycle/CloseEnrollmentGate';
const { privateKey } = generateKeyPairSync('ed25519');
const enc = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now()/1000);
const payload = enc({alg:'EdDSA',typ:'JWT'}) + '.' + enc({aud:path,iat:now,nbf:now-5,exp:now+60});
const jwt = payload + '.' + sign(null,Buffer.from(payload),privateKey).toString('base64url');
async function probe(headers) {
  const session = h2.connect('http://fleet-manager:9081');
  return new Promise((resolve,reject) => {
    const fail = () => { session.destroy(); reject(new Error('private endpoint probe failed')); };
    const timer = setTimeout(fail,5000);
    session.on('error', fail);
    const req = session.request({':method':'POST', ':path':path, 'content-type':'application/vnd.restate.invocation.v5', ...headers});
    req.on('error', fail);
    req.on('response', h => { clearTimeout(timer); resolve(h[':status']); req.close(); session.close(); });
    req.end();
  });
}
(async () => {
  const scheme = {'x-restate-signature-scheme':'v1'};
  const statuses = [];
  for (const headers of [{},scheme,{...scheme,'x-restate-jwt-v1':'not-a-jwt'},{...scheme,'x-restate-jwt-v1':jwt}]) {
    statuses.push(await probe(headers));
  }
  console.log(JSON.stringify(statuses));
})().catch(()=>{ process.exitCode=1; });`;
  const value: unknown = JSON.parse(
    docker(
      [
        'exec',
        isolatedContainer('fleet-durability-caller'),
        'node',
        '-e',
        script,
      ],
      30_000,
    ),
  );
  assert(Array.isArray(value) && value.length === 4);
  for (const status of value as unknown[]) {
    assert(
      status === 401 || status === 403,
      'Expected identity rejection at private endpoint',
    );
  }
}
