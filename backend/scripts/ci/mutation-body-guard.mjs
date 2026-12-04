#!/usr/bin/env node
/**
 * Phase 2 Package E (REV-048) — guard against unsafe mutation bodies (SEC-21).
 *
 * The global ValidationPipe (`whitelist: true`) validates and strips a body
 * ONLY when the parameter's reflected type is a class. A `@Body()` typed as
 * `any`, `unknown`, `object`, `Record<…>`, `Partial<…>` / `Pick<…>` /
 * `Omit<…>`, an intersection or union, an inline object literal, an
 * interface or a type alias reaches the service unvalidated: every field the
 * client sends (`tenantId`, `deletedAt`, …) survives. This guard parses
 * every controller with the TypeScript compiler and classifies each `@Body`
 * parameter of a POST / PUT / PATCH / DELETE route:
 *
 *   SAFE       the whole body is a class declared in backend/src (a DTO)
 *   FIELD      `@Body('name')` extracting one primitive field
 *   UNSAFE     anything else
 *
 * Every UNSAFE parameter must be listed in the exceptions inventory
 * (scripts/ci/mutation-body-exceptions.json) with a reason. The guard fails
 * on a NEW unsafe body (not in the inventory) and on a STALE inventory entry
 * (no longer present), so the inventory can only shrink deliberately.
 *
 *   node scripts/ci/mutation-body-guard.mjs            check (exit 1 on failure)
 *   node scripts/ci/mutation-body-guard.mjs --json     machine-readable report
 *   node scripts/ci/mutation-body-guard.mjs --list     print the unsafe inventory
 *
 * Static analysis only: no build, no database, no network.
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ts = createRequire(join(BACKEND, 'package.json'))('typescript');
export const EXCEPTIONS_FILE = join(BACKEND, 'scripts', 'ci', 'mutation-body-exceptions.json');

const MUTATIONS = new Set(['Post', 'Put', 'Patch', 'Delete']);
const PRIMITIVE = new Set([ts.SyntaxKind.StringKeyword, ts.SyntaxKind.NumberKeyword, ts.SyntaxKind.BooleanKeyword]);

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts') && !p.endsWith('.spec.ts')) out.push(p);
  }
  return out;
}

const decoratorsOf = (node) => (ts.canHaveDecorators?.(node) ? ts.getDecorators(node) ?? [] : node.decorators ?? []);
function decoratorCall(d) {
  const e = d.expression;
  if (ts.isCallExpression(e) && ts.isIdentifier(e.expression)) return { name: e.expression.text, args: e.arguments };
  if (ts.isIdentifier(e)) return { name: e.text, args: [] };
  return null;
}

/** Names of every class declared in the given sources (DTO candidates). */
export function collectClassNames(sources) {
  const names = new Set();
  for (const { text, file } of sources) {
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
    const visit = (n) => { if (ts.isClassDeclaration(n) && n.name) names.add(n.name.text); ts.forEachChild(n, visit); };
    visit(sf);
  }
  return names;
}

function classifyType(typeNode, classNames) {
  if (!typeNode) return { kind: 'UNSAFE', why: 'untyped (any)' };
  if (typeNode.kind === ts.SyntaxKind.AnyKeyword) return { kind: 'UNSAFE', why: 'any' };
  if (typeNode.kind === ts.SyntaxKind.UnknownKeyword) return { kind: 'UNSAFE', why: 'unknown' };
  if (typeNode.kind === ts.SyntaxKind.ObjectKeyword) return { kind: 'UNSAFE', why: 'object' };
  if (ts.isTypeLiteralNode(typeNode)) return { kind: 'UNSAFE', why: 'inline object type' };
  if (ts.isIntersectionTypeNode(typeNode)) return { kind: 'UNSAFE', why: 'intersection type' };
  if (ts.isUnionTypeNode(typeNode)) return { kind: 'UNSAFE', why: 'union type' };
  if (ts.isArrayTypeNode(typeNode)) return { kind: 'UNSAFE', why: 'array body (elements not validated)' };
  if (ts.isTypeReferenceNode(typeNode)) {
    const name = typeNode.typeName.getText();
    if (typeNode.typeArguments?.length) return { kind: 'UNSAFE', why: `generic ${name}<…>` };
    if (classNames.has(name.split('.').pop())) return { kind: 'SAFE', why: `class ${name}` };
    return { kind: 'UNSAFE', why: `${name} is not a class declared in backend/src` };
  }
  return { kind: 'UNSAFE', why: `type ${ts.SyntaxKind[typeNode.kind]}` };
}

/**
 * Scan controller sources. `sources` = [{ file (repo-relative), text }].
 * Returns [{ file, controller, method, http, param, kind, why }].
 */
export function scanSources(sources, classNames) {
  const out = [];
  for (const { file, text } of sources) {
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
    const visit = (node) => {
      if (ts.isClassDeclaration(node) && node.name) {
        const controller = node.name.text;
        for (const m of node.members) {
          if (!ts.isMethodDeclaration(m) || !m.name) continue;
          const http = decoratorsOf(m).map(decoratorCall).find((d) => d && MUTATIONS.has(d.name));
          if (!http) continue;
          for (const p of m.parameters) {
            const body = decoratorsOf(p).map(decoratorCall).find((d) => d && d.name === 'Body');
            if (!body) continue;
            const param = p.name.getText(sf);
            const fieldArg = body.args[0] && ts.isStringLiteralLike(body.args[0]) ? body.args[0].text : null;
            let c;
            if (fieldArg !== null) {
              const t = p.type;
              const prim = t && (PRIMITIVE.has(t.kind)
                || (ts.isArrayTypeNode(t) && PRIMITIVE.has(t.elementType.kind))
                || (ts.isUnionTypeNode(t) && t.types.every((x) => PRIMITIVE.has(x.kind) || x.kind === ts.SyntaxKind.UndefinedKeyword || (ts.isLiteralTypeNode(x)))));
              c = prim ? { kind: 'FIELD', why: `@Body('${fieldArg}') primitive` } : { kind: 'UNSAFE', why: `@Body('${fieldArg}') non-primitive field` };
            } else {
              c = classifyType(p.type, classNames);
            }
            out.push({ file, controller, method: m.name.getText(sf), http: http.name.toUpperCase(), param, ...c });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
}

export const keyOf = (e) => `${e.file}#${e.controller}.${e.method}(${e.param})`;

/** Compare findings with the inventory. */
export function evaluate(findings, inventory) {
  const unsafe = findings.filter((f) => f.kind === 'UNSAFE');
  const listed = new Map(inventory.map((e) => [keyOf(e), e]));
  const found = new Set(unsafe.map(keyOf));
  const missingReason = inventory.filter((e) => !e.reason || String(e.reason).trim().length < 8).map(keyOf);
  return {
    total: findings.length,
    safe: findings.filter((f) => f.kind === 'SAFE').length,
    field: findings.filter((f) => f.kind === 'FIELD').length,
    unsafe: unsafe.length,
    newUnsafe: unsafe.filter((f) => !listed.has(keyOf(f))),
    stale: inventory.filter((e) => !found.has(keyOf(e))).map(keyOf),
    missingReason,
  };
}

export function loadRepo() {
  const all = walk(join(BACKEND, 'src'));
  const sources = all.map((p) => ({ file: relative(BACKEND, p).split('\\').join('/'), text: readFileSync(p, 'utf8') }));
  const classNames = collectClassNames(sources);
  const controllers = sources.filter((s) => s.file.endsWith('.controller.ts'));
  return { findings: scanSources(controllers, classNames), controllers: controllers.length };
}

export function loadInventory(file = EXCEPTIONS_FILE) {
  if (!existsSync(file)) return [];
  return JSON.parse(readFileSync(file, 'utf8')).exceptions ?? [];
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { findings, controllers } = loadRepo();
  const inventory = loadInventory();
  const r = evaluate(findings, inventory);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ controllers, ...r, findings }, null, 2));
  } else if (process.argv.includes('--list')) {
    for (const f of findings.filter((x) => x.kind === 'UNSAFE')) console.log(`${keyOf(f)}  ${f.http}  ${f.why}`);
  } else {
    console.log(`mutation-body guard: ${controllers} controllers, ${r.total} @Body parameters on mutation routes — ${r.safe} class DTO, ${r.field} single primitive field, ${r.unsafe} unvalidated (${inventory.length} inventoried)`);
    for (const f of r.newUnsafe) console.log(`✗ NEW unvalidated body: ${keyOf(f)} [${f.http}] — ${f.why}. Use a class DTO, or inventory it with a reason in scripts/ci/mutation-body-exceptions.json.`);
    for (const k of r.stale) console.log(`✗ STALE inventory entry (no longer an unvalidated body): ${k} — remove it from the inventory.`);
    for (const k of r.missingReason) console.log(`✗ inventory entry without a reason: ${k}`);
  }
  const failed = r.newUnsafe.length || r.stale.length || r.missingReason.length;
  if (!process.argv.includes('--json') && !process.argv.includes('--list')) console.log(failed ? 'FAIL' : 'OK');
  process.exit(failed ? 1 : 0);
}
