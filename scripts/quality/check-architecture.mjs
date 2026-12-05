import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const slash = (p) => p.split(path.sep).join('/');
const moduleOf = (p) => /^src\/modules\/([^/]+)\/(.*)$/.exec(p);
const isTest = (p) => /(?:\/__tests__\/|\.(?:spec|test|e2e-spec)\.ts$)/.test(p);
const publicPath = (p) => /^(?:index\.ts|contracts\/|[^/]+\.module\.ts$)/.test(p);

/** Check resolved paths, not raw import strings (aliases and relative imports are equivalent). */
export function rules(from, to) {
  const a = moduleOf(from), b = moduleOf(to);
  const hits = [];
  if (a && b && a[1] !== b[1] && !publicPath(b[2])) hits.push('module-private');
  if (/^src\/(?:platform|shared)\//.test(from) && b) hits.push('technical-to-business');
  if (from.startsWith('src/shared/') && to.startsWith('src/platform/')) hits.push('shared-to-platform');
  if (a && b && a[1] === b[1]) {
    if (a[2].startsWith('domain/') && /^(application|infrastructure|presentation)\//.test(b[2])) hits.push('domain-inward');
    if (a[2].startsWith('application/') && /^(infrastructure|presentation)\//.test(b[2])) hits.push('application-inward');
    if (a[2].startsWith('presentation/') && b[2].startsWith('infrastructure/')) hits.push('presentation-persistence');
    if (a[2].startsWith('contracts/') && /^(domain|application|infrastructure|presentation)\//.test(b[2])) hits.push('contract-private');
  }
  if (a?.[2].startsWith('domain/') && /^(?:@nestjs\/|mongoose(?:\/|$)|@restatedev\/)/.test(to)) hits.push('domain-framework');
  if (a?.[2].startsWith('contracts/') && /^(?:@nestjs\/|mongoose(?:\/|$))/.test(to)) hits.push('contract-framework');
  if (a && to.startsWith('src/app/')) hits.push('module-to-composition');
  return hits;
}

/** Collect static imports, re-exports, literal require and dynamic imports. */
export function imports(source) {
  const result = [];
  const visit = (node) => {
    let s;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) s = node.moduleSpecifier;
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) s = node.moduleReference.expression;
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) s = node.argument.literal;
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) s = node.arguments[0];
    if (s && ts.isStringLiteralLike(s)) result.push(s.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...new Set(result)];
}

export function scan(root) {
  const config = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  if (parsed.errors.length) throw new Error(parsed.errors.map(e => ts.flattenDiagnosticMessageText(e.messageText, '\n')).join('\n'));
  const cache = ts.createModuleResolutionCache(root, x => ts.sys.useCaseSensitiveFileNames ? x : x.toLowerCase(), parsed.options);
  const violations = new Set();
  const graph = new Map();
  for (const file of parsed.fileNames) {
    const from = slash(path.relative(root, file));
    if (!from.startsWith('src/') || isTest(from) || from.endsWith('.d.ts')) continue;
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const specifier of imports(source)) {
      const resolved = ts.resolveModuleName(specifier, file, parsed.options, ts.sys, cache).resolvedModule;
      const to = resolved && !resolved.isExternalLibraryImport ? slash(path.relative(root, resolved.resolvedFileName)) : specifier;
      const a = moduleOf(from), b = moduleOf(to);
      if (a && b && a[1] !== b[1] && !a[2].startsWith('scripts/')) {
        if (!graph.has(a[1])) graph.set(a[1], new Set());
        graph.get(a[1]).add(b[1]);
      }
      for (const rule of rules(from, to)) violations.add(`${rule} | ${from} | ${to}`);
      if (!resolved && /^(?:\.|@\/|@modules\/|@platform\/|@shared\/)/.test(specifier)) violations.add(`unresolved | ${from} | ${specifier}`);
    }
  }
  // A module edge is cyclic if its destination can reach its source.
  function reaches(start, target, seen = new Set()) {
    if (start === target) return true;
    if (seen.has(start)) return false;
    seen.add(start);
    return [...(graph.get(start) ?? [])].some(next => reaches(next, target, seen));
  }
  for (const [from, targets] of graph) {
    for (const to of targets) if (reaches(to, from)) violations.add(`module-cycle | ${from} | ${to}`);
  }
  return [...violations].sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = process.cwd();
  const actual = scan(root);
  const baseline = JSON.parse(fs.readFileSync(path.join(root, 'scripts/quality/architecture-baseline.json'), 'utf8'));
  const added = actual.filter(v => !baseline.includes(v));
  const stale = baseline.filter(v => !actual.includes(v));
  for (const v of added) console.error(`NEW: ${v}`);
  for (const v of stale) console.error(`REMOVE STALE EXCEPTION: ${v}`);
  console.log(`Architecture: ${actual.length} existing violations; ${added.length} new; ${stale.length} stale.`);
  if (added.length || stale.length) process.exitCode = 1;
}
