// Phase 7A (L-1) — unit test of the readiness CHECK-constraint comparison.
// PostgreSQL flattens nested same-operator boolean groups when a dumped
// constraint is re-parsed (pg_dump / pg_restore); readiness must accept that
// and nothing else. Run: node --test scripts/release/tests/check-canonical.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readinessModule } from '../lib/readiness-check.mjs';

const { canonicalCheck: c } = readinessModule();
const BACKEND = new URL('../../../', import.meta.url).pathname;
const expected = JSON.parse(readFileSync(join(BACKEND, 'prisma', 'release', 'expected-schema.json'), 'utf8'));
const fb = expected.tables.financial_batches.constraints.financial_batches_chk;
const flattened = fb.replace('((length("idempotencyKey") >= 8) AND (length("idempotencyKey") <= 100))', '(length("idempotencyKey") >= 8) AND (length("idempotencyKey") <= 100)');

test('CHECK-CANON-01 flattened nested AND (dump/restore form) is the same constraint', () => {
  assert.notEqual(flattened, fb);
  assert.equal(c(flattened), c(fb));
});
test('CHECK-CANON-02 a changed literal is still a different constraint', () => {
  assert.notEqual(c(flattened.replace('>= 8', '>= 9')), c(fb));
});
test('CHECK-CANON-03 AND vs OR, operand order and mixed grouping still differ', () => {
  assert.notEqual(c('c:CHECK (((a > 1) OR (b > 1)))'), c('c:CHECK (((a > 1) AND (b > 1)))'));
  assert.notEqual(c('c:CHECK (((a > 1) AND (b > 1)))'), c('c:CHECK (((b > 1) AND (a > 1)))'));
  assert.notEqual(c('c:CHECK ((((a > 1) OR (b > 1)) AND (c > 1)))'), c('c:CHECK (((a > 1) OR ((b > 1) AND (c > 1))))'));
});
test('CHECK-CANON-04 AND inside a quoted literal is not an operator', () => {
  assert.notEqual(c("c:CHECK (((x)::text = 'a AND b'::text))"), c("c:CHECK ((((x)::text = 'a'::text) AND (b)))"));
});
test('CHECK-CANON-05 NOT VALID is preserved', () => {
  assert.notEqual(c('c:CHECK ((a > 1)) NOT VALID'), c('c:CHECK ((a > 1))'));
});
test('CHECK-CANON-06 canonical form is idempotent for every expected CHECK', () => {
  let n = 0;
  for (const t of Object.values(expected.tables)) for (const v of Object.values(t.constraints)) if (v.startsWith('c:')) { n++; assert.equal(c(c(v)), c(v)); }
  assert.ok(n >= 10);
});
