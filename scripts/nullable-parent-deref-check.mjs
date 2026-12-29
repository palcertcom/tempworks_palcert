#!/usr/bin/env node
/**
 * Doc 100 F-6 — review rule against unsafe dereferencing of parents that may
 * be missing.
 *
 * The approved historical foreign-key exceptions (backend/prisma/release/
 * fk-validation-exceptions.json) leave rows whose parent no longer exists:
 * attendance_records.employeeId, candidate_workflow_assignments.candidateId,
 * employee_stage_approvals.employeeId, employee_workflow_assignments.employeeId,
 * employment_contracts.employeeId and employment_contracts.documentId. Prisma
 * returns null for such a "required" relation, so `x.candidate.id` throws and
 * turns into an HTTP 500.
 *
 * Rule: in every backend source file that touches one of those models, a
 * direct (non-optional) dereference `<expr>.candidate.<prop>`,
 * `<expr>.employee.<prop>` or `<expr>.document.<prop>` is refused unless the
 * line carries `@nullable-parent-reviewed: <reason>` (the code has checked the
 * relation first). Prisma model accessors (`prisma.employee.findMany`, ...)
 * are not dereferences and are ignored.
 *
 *   node scripts/nullable-parent-deref-check.mjs            check the backend
 *   node scripts/nullable-parent-deref-check.mjs --selftest  prove the rule fires
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'backend', 'src');
const MODELS = /\b(attendanceRecord|candidateWorkflowAssignment|employeeStageApproval|employeeWorkflowAssignment|employmentContract|attendance_records|candidate_workflow_assignments|employee_stage_approvals|employee_workflow_assignments|employment_contracts)\b/;
const DEREF = /([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*|\[[^\]]*\]|\))*)\.(candidate|employee|document)\.([A-Za-z_$][\w$]*)/g;
const CLIENT_OPS = new Set(['findMany', 'findFirst', 'findUnique', 'findFirstOrThrow', 'findUniqueOrThrow', 'count', 'update', 'updateMany', 'create', 'createMany', 'delete', 'deleteMany', 'upsert', 'aggregate', 'groupBy']);
const MARK = '@nullable-parent-reviewed:';

export function findings(text, file = '<input>') {
  if (!MODELS.test(text)) return [];
  const out = [];
  text.split('\n').forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '');
    if (line.includes(MARK)) return;
    for (const m of code.matchAll(DEREF)) {
      if (CLIENT_OPS.has(m[3])) continue; // prisma.employee.findMany(...) — a model accessor
      if (/^\s*import\b/.test(code)) continue;
      out.push({ file, line: i + 1, expr: m[0] });
    }
  });
  return out;
}

function walk(dir, acc = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (p.endsWith('.ts') && !p.endsWith('.spec.ts') && !p.endsWith('.d.ts')) acc.push(p);
  }
  return acc;
}

function selftest() {
  const sample = [
    "const a = await prisma.candidateWorkflowAssignment.findFirst({ include: { candidate: true } });",
    "return a.candidate.firstName;",                        // must be flagged
    "return a.candidate?.firstName;",                       // optional chaining: fine
    "await tx.employee.findMany({});",                      // model accessor: fine
    "if (a.employee) x = a.employee.id; // @nullable-parent-reviewed: checked on this line",
    "const n = p.assignment.employee.tenantId;",           // must be flagged
  ].join('\n');
  const f = findings(sample);
  const lines = f.map((x) => x.line).join(',');
  const ok = lines === '2,6' && findings('const x = a.candidate.id;').length === 0;
  console.log(`${ok ? 'PASS' : 'FAIL'} selftest: flagged lines ${lines} (expected 2,6); files without the models are out of scope`);
  return ok;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes('--selftest')) process.exit(selftest() ? 0 : 1);
  if (!selftest()) process.exit(1);
  const all = walk(SRC).flatMap((p) => findings(readFileSync(p, 'utf8'), relative(ROOT, p)));
  for (const f of all) console.log(`FAIL ${f.file}:${f.line}  ${f.expr}  — check the relation for null first and mark the line "${MARK} <reason>"`);
  console.log(all.length ? `nullable-parent dereference check: ${all.length} unreviewed` : 'nullable-parent dereference check: no unreviewed dereference');
  process.exit(all.length ? 1 : 0);
}
