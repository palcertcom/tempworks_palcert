// Phase 2 (BD-22) — component test of the shared document-expiry rule with
// deterministic clocks (compiled module; no network, no database). The
// process time zone is irrelevant: the rule is anchored to Europe/Bratislava.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { BACKEND_DIR } from '../lib/paths.mjs';

const req = createRequire(join(BACKEND_DIR, 'package.json'));
const X = req(join(BACKEND_DIR, 'dist', 'src', 'documents', 'document-expiry.js'));
const { zonedDayStart, zonedDate, zoneOffsetMs, isExpiredAt, expiredWhere, expiringSoonWhere, validWhere, EXPIRY_TIME_ZONE } = X;

const at = (iso) => new Date(iso);
const D = (ymd) => new Date(`${ymd}T00:00:00.000Z`); // how a date-only expiry is stored

test('the business time zone is Europe/Bratislava', () => {
  assert.equal(EXPIRY_TIME_ZONE, 'Europe/Bratislava');
});

test('winter (CET, UTC+1): start of day and offsets', () => {
  assert.equal(zoneOffsetMs(at('2026-01-15T12:00:00Z')), 3_600_000);
  assert.equal(zonedDayStart(at('2026-01-15T12:00:00Z')).toISOString(), '2026-01-14T23:00:00.000Z');
  assert.equal(zonedDayStart(at('2026-01-15T12:00:00Z'), 1).toISOString(), '2026-01-15T23:00:00.000Z');
});

test('summer (CEST, UTC+2): start of day and offsets', () => {
  assert.equal(zoneOffsetMs(at('2026-07-15T12:00:00Z')), 7_200_000);
  assert.equal(zonedDayStart(at('2026-07-15T12:00:00Z')).toISOString(), '2026-07-14T22:00:00.000Z');
});

test('a document is valid through the whole expiry day and expired from the next local midnight', () => {
  // winter
  assert.equal(isExpiredAt(D('2026-01-15'), at('2026-01-15T00:30:00Z')), false, 'expiry day, early morning');
  assert.equal(isExpiredAt(D('2026-01-15'), at('2026-01-15T22:59:59.999Z')), false, 'expiry day 23:59:59.999 local');
  assert.equal(isExpiredAt(D('2026-01-15'), at('2026-01-15T23:00:00.000Z')), true, '00:00 local next day');
  // summer
  assert.equal(isExpiredAt(D('2026-07-15'), at('2026-07-15T21:59:59.999Z')), false, 'summer: 23:59:59.999 local');
  assert.equal(isExpiredAt(D('2026-07-15'), at('2026-07-15T22:00:00.000Z')), true, 'summer: 00:00 local next day');
});

test('today / yesterday / future / missing', () => {
  const now = at('2026-12-04T10:00:00Z');
  assert.equal(isExpiredAt(D('2026-12-04'), now), false, 'today');
  assert.equal(isExpiredAt(D('2026-12-03'), now), true, 'yesterday');
  assert.equal(isExpiredAt(D('2026-12-05'), now), false, 'future');
  assert.equal(isExpiredAt(null, now), false, 'missing expiry date');
  assert.equal(isExpiredAt(undefined, now), false, 'missing expiry date');
});

test('UTC midnight is still the previous Bratislava day before 01:00/02:00 local: no early expiry', () => {
  // 2026-12-04T23:30Z is already 2026-12-05 00:30 in Bratislava.
  assert.equal(zonedDate(at('2026-12-04T23:30:00Z')), '2026-12-05');
  assert.equal(isExpiredAt(D('2026-12-04'), at('2026-12-04T22:30:00Z')), false, '23:30 local on the expiry day');
  assert.equal(isExpiredAt(D('2026-12-04'), at('2026-12-04T23:30:00Z')), true, '00:30 local the day after');
});

test('local-midnight storage convention maps to the same calendar date', () => {
  // 2026-06-04T22:00Z = 2026-06-05 00:00 CEST → expiry date 2026-06-05
  const stored = at('2026-06-04T22:00:00Z');
  assert.equal(zonedDate(stored), '2026-06-05');
  assert.equal(isExpiredAt(stored, at('2026-06-05T21:00:00Z')), false);
  assert.equal(isExpiredAt(stored, at('2026-06-05T22:00:00Z')), true);
});

test('DST transitions (spring forward 2026-03-29, fall back 2026-10-25)', () => {
  // The day of the spring change is 23 h long, the autumn one 25 h.
  const s0 = zonedDayStart(at('2026-03-29T12:00:00Z'));
  const s1 = zonedDayStart(at('2026-03-29T12:00:00Z'), 1);
  assert.equal(s0.toISOString(), '2026-03-28T23:00:00.000Z');
  assert.equal(s1.toISOString(), '2026-03-29T22:00:00.000Z');
  assert.equal((s1 - s0) / 3_600_000, 23);
  const a0 = zonedDayStart(at('2026-10-25T12:00:00Z'));
  const a1 = zonedDayStart(at('2026-10-25T12:00:00Z'), 1);
  assert.equal(a0.toISOString(), '2026-10-24T22:00:00.000Z');
  assert.equal(a1.toISOString(), '2026-10-25T23:00:00.000Z');
  assert.equal((a1 - a0) / 3_600_000, 25);
  // Expiry on the transition days.
  assert.equal(isExpiredAt(D('2026-03-29'), at('2026-03-29T21:59:59Z')), false);
  assert.equal(isExpiredAt(D('2026-03-29'), at('2026-03-29T22:00:00Z')), true);
  assert.equal(isExpiredAt(D('2026-10-25'), at('2026-10-25T22:59:59Z')), false);
  assert.equal(isExpiredAt(D('2026-10-25'), at('2026-10-25T23:00:00Z')), true);
  // An instant inside the repeated autumn hour stays on 2026-10-25.
  assert.equal(zonedDate(at('2026-10-25T00:30:00Z')), '2026-10-25');
  assert.equal(zonedDate(at('2026-10-25T01:30:00Z')), '2026-10-25');
});

test('Prisma predicates: expired, expiring-soon window and valid are built from the same day boundaries', () => {
  const now = at('2026-12-04T10:00:00Z');
  const e = expiredWhere(now);
  assert.deepEqual(e.OR[0], { status: 'EXPIRED' });
  assert.equal(e.OR[1].expiryDate.lt.toISOString(), '2026-12-03T23:00:00.000Z');
  const s = expiringSoonWhere(now, 60);
  assert.equal(s.expiryDate.gte.toISOString(), '2026-12-03T23:00:00.000Z');
  // today + 60 = 2027-02-02 inclusive → upper bound is the start of 2027-02-03 (CET)
  assert.equal(s.expiryDate.lt.toISOString(), '2027-02-02T23:00:00.000Z');
  assert.deepEqual(s.NOT, { status: 'EXPIRED' });
  const v = validWhere(now, 60);
  assert.equal(v.status, 'VERIFIED');
  assert.equal(v.OR[1].expiryDate.gte.toISOString(), s.expiryDate.lt.toISOString(), 'valid starts where expiring-soon ends');
});
