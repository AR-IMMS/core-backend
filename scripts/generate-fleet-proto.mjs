import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const fleetProtoDir = resolve(repoRoot, '..', 'fleet-manager', 'proto');
const outputDir = join(repoRoot, 'src', 'generated-fleet');
const binDir = join(repoRoot, 'node_modules', '.bin');
const checkOnly = process.argv.includes('--check');

const GOOGLE_RPC_STATUS_PROTO = `syntax = "proto3";
package google.rpc;
import "google/protobuf/any.proto";
option go_package = "google.golang.org/genproto/googleapis/rpc/status;status";

message Status {
  int32 code = 1;
  string message = 2;
  repeated google.protobuf.Any details = 3;
}
`;

const GOOGLE_RPC_ERROR_DETAILS_PROTO = `syntax = "proto3";
package google.rpc;
option go_package = "google.golang.org/genproto/googleapis/rpc/errdetails;errdetails";

message ErrorInfo {
  string reason = 1;
  string domain = 2;
  map<string, string> metadata = 3;
}
`;

function walkFiles(dir, base = dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walkFiles(full, base));
    } else if (stat.isFile()) {
      results.push(relative(base, full).replaceAll('\\', '/'));
    }
  }
  return results.sort();
}

const tempRoot = mkdtempSync(join(tmpdir(), 'fleet-v1-ts-'));
try {
  const workProto = join(tempRoot, 'proto');
  mkdirSync(join(workProto, 'fleet'), { recursive: true });
  mkdirSync(join(workProto, 'google', 'rpc'), { recursive: true });

  cpSync(join(fleetProtoDir, 'fleet'), join(workProto, 'fleet'), {
    recursive: true,
  });
  writeFileSync(join(workProto, 'buf.yaml'), 'version: v2\n', 'utf8');
  writeFileSync(
    join(workProto, 'google', 'rpc', 'status.proto'),
    GOOGLE_RPC_STATUS_PROTO,
    'utf8',
  );
  writeFileSync(
    join(workProto, 'google', 'rpc', 'error_details.proto'),
    GOOGLE_RPC_ERROR_DETAILS_PROTO,
    'utf8',
  );

  const templatePath = join(tempRoot, 'buf.gen.ts.yaml');
  const pluginBin = join(
    binDir,
    process.platform === 'win32'
      ? 'protoc-gen-ts_proto.cmd'
      : 'protoc-gen-ts_proto',
  );
  writeFileSync(
    templatePath,
    `version: v2\nplugins:\n  - local: ${JSON.stringify(pluginBin)}\n    out: gen/ts\n    opt:\n      - outputServices=grpc-js\n      - forceLong=string\n      - esModuleInterop=true\n      - useOptionals=messages\n      - useDate=true\n`,
    'utf8',
  );

  execFileSync('buf', ['build'], { cwd: workProto, stdio: 'inherit' });
  execFileSync('buf', ['generate', '--template', templatePath], {
    cwd: workProto,
    stdio: 'inherit',
  });

  const prettierBin = join(
    binDir,
    process.platform === 'win32' ? 'prettier.cmd' : 'prettier',
  );
  const generatedDir = join(workProto, 'gen', 'ts');
  execFileSync(
    prettierBin,
    [
      '--config',
      join(repoRoot, '.prettierrc'),
      '--write',
      `${generatedDir.replaceAll('\\', '/')}/**/*.ts`,
    ],
    {
      cwd: repoRoot,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    },
  );

  if (checkOnly) {
    const committedFiles = walkFiles(outputDir);
    const generatedFiles = walkFiles(generatedDir);
    if (JSON.stringify(committedFiles) !== JSON.stringify(generatedFiles)) {
      throw new Error(
        `Generated Fleet TS file mismatch: committed=${JSON.stringify(committedFiles)} generated=${JSON.stringify(generatedFiles)}`,
      );
    }
    for (const rel of committedFiles) {
      const a = readFileSync(join(outputDir, rel), 'utf8').replaceAll('\r\n', '\n');
      const b = readFileSync(join(generatedDir, rel), 'utf8').replaceAll('\r\n', '\n');
      if (a !== b) {
        throw new Error(`Generated Fleet TS binding drift detected in src/generated-fleet/${rel}`);
      }
    }
    console.log(`Fleet TS binding drift check PASS (${committedFiles.length} files).`);
  } else {
    rmSync(outputDir, { recursive: true, force: true });
    cpSync(generatedDir, outputDir, { recursive: true });
    const generatedFiles = walkFiles(outputDir);
    console.log(`Generated ${generatedFiles.length} Fleet TS files in src/generated-fleet/.`);
  }
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
