import { execFileSync } from 'node:child_process';
import {
  cpSync,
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
const protoDir = join(
  repoRoot,
  'docs',
  'shared',
  'contracts',
  'fleet-management',
  'proto',
);
const committedDir = join(repoRoot, 'src', 'generated');
const binDir = join(repoRoot, 'node_modules', '.bin');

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

const tempRoot = mkdtempSync(join(tmpdir(), 'core-proto-check-'));
try {
  const workProto = join(tempRoot, 'proto');
  cpSync(protoDir, workProto, { recursive: true });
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

  execFileSync('buf', ['lint'], { cwd: workProto, stdio: 'inherit' });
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
  const committedFiles = walkFiles(committedDir);
  const generatedFiles = walkFiles(generatedDir);
  if (JSON.stringify(committedFiles) !== JSON.stringify(generatedFiles)) {
    throw new Error(
      `Generated file mismatch: committed=${JSON.stringify(committedFiles)} generated=${JSON.stringify(generatedFiles)}`,
    );
  }
  for (const rel of committedFiles) {
    const a = readFileSync(join(committedDir, rel), 'utf8').replaceAll(
      '\r\n',
      '\n',
    );
    const b = readFileSync(join(generatedDir, rel), 'utf8').replaceAll(
      '\r\n',
      '\n',
    );
    if (a !== b) {
      throw new Error(`Generated TypeScript binding drift detected in src/generated/${rel}`);
    }
  }
  console.log(
    `Proto lint, build, and TS binding drift check PASS (${committedFiles.join(', ')}).`,
  );
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
