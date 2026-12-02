import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { imports, rules, scan } from './check-architecture.mjs';

const a = 'src/modules/a/';
const b = 'src/modules/b/';
test('cross-module imports must use the public boundary', () => {
  assert.deepEqual(rules(a + 'application/use.ts', b + 'contracts/index.ts'), []);
  assert.deepEqual(rules(a + 'application/use.ts', b + 'index.ts'), []);
  assert.ok(rules(a + 'application/use.ts', b + 'domain/entity.ts').includes('module-private'));
});
test('clean architecture and ownership rules', () => {
  assert.ok(rules(a + 'domain/entity.ts', a + 'application/use.ts').includes('domain-inward'));
  assert.ok(rules(a + 'domain/entity.ts', '@nestjs/common').includes('domain-framework'));
  assert.ok(rules(a + 'application/use.ts', a + 'infrastructure/store.ts').includes('application-inward'));
  assert.ok(rules(a + 'presentation/controller.ts', a + 'infrastructure/store.ts').includes('presentation-persistence'));
  assert.ok(rules(a + 'contracts/api.ts', a + 'domain/entity.ts').includes('contract-private'));
  assert.ok(rules('src/platform/x.ts', a + 'index.ts').includes('technical-to-business'));
});
test('collects type imports, exports, and literal runtime imports', () => {
  const src = ts.createSourceFile('x.ts', `import type {X} from 'a'; export * from 'b'; import('c'); require('d'); type T = import('e').T;`, ts.ScriptTarget.Latest, true);
  assert.deepEqual(imports(src), ['a', 'b', 'c', 'd', 'e']);
});
test('resolves aliases and relative paths, rejects cycles and unresolved local imports', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'core-arch-'));
  const write = (name, content) => { const p = path.join(root, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content); };
  try {
    write('tsconfig.json', JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@modules/*': ['src/modules/*'] } } }));
    write(a + 'index.ts', `export * from '@modules/b/domain/entity'; import './missing';`);
    write(b + 'domain/entity.ts', `import '../../a';`);
    write(a + 'ignore.spec.ts', `import '@modules/b/does-not-exist';`);
    const result = scan(root);
    assert.ok(result.includes(`module-private | ${a}index.ts | ${b}domain/entity.ts`));
    assert.ok(result.includes(`unresolved | ${a}index.ts | ./missing`));
    assert.ok(result.includes('module-cycle | a | b'));
    assert.ok(result.includes('module-cycle | b | a'));
    assert.equal(result.length, 4);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
