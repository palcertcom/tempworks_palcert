// Source inventory, not proof of reachability. Deliberately keep dynamic
// delegates and raw SQL in a separate review list (false positives possible).
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const { Prisma } = require('@prisma/client');
const { references } = require('../../dist/src/ao/references');
const operations = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
]);
const models = new Map(
  Prisma.dmmf.datamodel.models.map((m) => [m.name[0].toLowerCase() + m.name.slice(1), m.dbName ?? m.name]),
);
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory()
      ? files(join(dir, d.name))
      : d.name.endsWith('.ts') && !d.name.endsWith('.spec.ts')
        ? [join(dir, d.name)]
        : [],
  );
}
export function writers() {
  const sites = [],
    raw = [],
    dynamic = [],
    contracts = references();
  const incoming = new Set(contracts.flatMap((r) => r.parents));
  const outgoing = new Set(contracts.map((r) => r.child));
  for (const path of files('src').sort()) {
    const src = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    function visit(node) {
      if (ts.isCallExpression(node) || ts.isTaggedTemplateExpression(node)) {
        const expr = node.expression ?? node.tag;
        if (ts.isPropertyAccessExpression(expr)) {
          const op = expr.name.text;
          const loc = () => ({
            file: path,
            line: src.getLineAndCharacterOfPosition(node.getStart()).line + 1,
            op,
          });
          if (operations.has(op)) {
            const name = expr.expression.name?.text,
              table = models.get(name);
            if (table) {
              const relation = op.startsWith('delete') ? incoming.has(table) : outgoing.has(table);
              let scope = node.parent;
              while (
                scope &&
                !ts.isMethodDeclaration(scope) &&
                !ts.isFunctionDeclaration(scope) &&
                !ts.isSourceFile(scope)
              )
                scope = scope.parent;
              const member = scope?.name?.getText() ?? '<module>';
              const id = path.slice(4, -3) + ':' + loc().line;
              const digest = createHash('sha256')
                .update(scope.getText().replace(/\r\n/g, '\n'))
                .digest('hex');
              sites.push({ ...loc(), table, relation, id, member, digest });
            } else if (/\b(tx|db|prisma|legacyPrisma)\b/.test(expr.expression.getText())) dynamic.push(loc());
          } else if (/^\$(queryRaw|executeRaw)(Unsafe)?$/.test(op)) {
            const sql = (node.template ?? node.arguments?.[0])?.getText() ?? '';
            if (
              /\b(INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+["a-z$][a-z0-9_]*|TRUNCATE|ALTER\s+TABLE)\b/i.test(
                sql,
              ) ||
              !/\bSELECT\b/i.test(sql)
            )
              raw.push(loc());
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(src);
  }
  const impacted = sites.filter((s) => s.relation);
  const summary = {
    direct: sites.length,
    relationshipCandidates: impacted.length,
    files: new Set(impacted.map((s) => s.file)).size,
    rawReview: raw.length,
    dynamicReview: dynamic.length,
  };
  assert(impacted.some((s) => s.table === 'attendance_records' && s.op === 'upsert'));
  assert(impacted.some((s) => s.table === 'workflow_stages' && s.op === 'delete'));
  return {
    scope: 'static review only, includes unchanged R2 and unmounted paths',
    summary,
    sites,
    raw,
    dynamic,
  };
}
