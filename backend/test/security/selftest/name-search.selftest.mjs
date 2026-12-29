// Phase 2 (BD-16) — component test of the shared search normalisation and
// person-name predicate (compiled module; no network, no database).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { BACKEND_DIR } from '../lib/paths.mjs';

const req = createRequire(join(BACKEND_DIR, 'package.json'));
const { normalizeSearchTerm, searchTokens, personSearchWhere, textSearchWhere, MAX_SEARCH_LENGTH, MAX_SEARCH_TOKENS } =
  req(join(BACKEND_DIR, 'dist', 'src', 'common', 'search', 'name-search.js'));

test('normalisation trims and collapses whitespace (spaces, tabs, newlines)', () => {
  assert.equal(normalizeSearchTerm('  Jana \t  Nováková \n'), 'Jana Nováková');
  assert.equal(normalizeSearchTerm('   '), '');
  assert.equal(normalizeSearchTerm(undefined), '');
  assert.equal(normalizeSearchTerm(42), '');
  assert.equal(normalizeSearchTerm(['a']), '');
});

test('normalisation bounds the term length and the word count', () => {
  assert.equal(normalizeSearchTerm('x'.repeat(500)).length, MAX_SEARCH_LENGTH);
  assert.equal(searchTokens(Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ')).length, MAX_SEARCH_TOKENS);
});

test('person search: every word must match a name field; identifiers match the whole term', () => {
  const w = personSearchWhere(' John   Smith ', { nameFields: ['firstName', 'lastName'], identifierFields: ['email'] });
  assert.deepEqual(w, { OR: [
    { AND: [
      { OR: [{ firstName: { contains: 'John', mode: 'insensitive' } }, { lastName: { contains: 'John', mode: 'insensitive' } }] },
      { OR: [{ firstName: { contains: 'Smith', mode: 'insensitive' } }, { lastName: { contains: 'Smith', mode: 'insensitive' } }] },
    ] },
    { email: { contains: 'John Smith', mode: 'insensitive' } },
  ] });
});

test('empty search builds no predicate', () => {
  assert.equal(personSearchWhere('  ', { nameFields: ['firstName'] }), null);
  assert.equal(textSearchWhere('', ['name']), null);
});

test('accents are NOT folded (BD-16 defers diacritic-insensitive matching)', () => {
  const w = textSearchWhere('Nováková', ['name']);
  assert.deepEqual(w, { OR: [{ name: { contains: 'Nováková', mode: 'insensitive' } }] });
});
