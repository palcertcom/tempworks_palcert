#!/usr/bin/env node
// Phase 7A (E6, gate step 14) — private storage invariants, checked on the
// compiled application and its source (no network, no bucket, no database).
// The runtime behaviour (authorized retrieval, cross-tenant denial, anonymous
// denial on restored objects) is covered by the security suite and the
// backup / restore drill; this step fails fast on the structural rules:
//
//   S1  object classes: documents, photos / avatars and unknown or malformed
//       keys are never public; only approved public assets (logos, branding)
//   S2  ACL: a new object is public-read only for the public-asset class
//   S3  the anonymous /uploads route serves public assets only
//   S4  one ACL source: the only PutObject in the source takes the ACL from
//       aclForClass(); no literal public-read ACL anywhere else
//   S5  the main.ts /uploads route goes through isStaticallyServable first
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const req = createRequire(join(BACKEND, 'package.json'));
const P = req(join(BACKEND, 'dist', 'src', 'common', 'storage', 'storage-asset-policy.js'));
const results = [];
const check = (id, ok, detail) => { results.push({ id, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`); };

const U = '0b3f6a52-6f41-4d0e-9a51-1a2b3c4d5e6f';
// Object keys (as stored; the anonymous route sees the same path under /uploads/).
const confidential = [
  `documents/${U}.pdf`, `finance/${U}.pdf`, `vehicles/v1/${U}.pdf`, `profile-notes/${U}.pdf`,
  `employees/e1/work-history/${U}.pdf`, `application-drafts/d1/docs/${U}.pdf`,
  'backups/full.zip', 'documents/../agencies/a1/logos/x.png', '', 'unknown/file.bin', '.hidden/x',
];
const personal = ['employees/e1/photos/p.jpg', 'users/u1/avatars/a.png', 'applicants/a1/photos/p.jpg', 'application-drafts/d1/photo/p.jpg', `avatars/${U}.png`];
const pub = ['agencies/a1/logos/tenant-a.png', 'tenants/t1/branding/logo.svg', 'settings/branding/logo.png'];

const cls = (k) => P.classifyStorageKey(k);
const bad1 = [...confidential, ...personal].filter((k) => cls(k) === 'public-asset');
check('S1', bad1.length === 0 && pub.every((k) => cls(k) === 'public-asset'), bad1.length ? `public: ${bad1.join(', ')}` : `${confidential.length + personal.length} non-public keys, ${pub.length} public asset(s)`);
check('S2', P.aclForClass('confidential') === 'private' && P.aclForClass('personal-image') === 'private' && P.aclForClass('public-asset') === 'public-read', 'private unless public-asset');
const served = [...confidential, ...personal].filter((k) => P.isStaticallyServable(k));
check('S3', served.length === 0, served.length ? `anonymously servable: ${served.join(', ')}` : 'no confidential / personal key is anonymously servable');

const files = [];
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p); } };
walk(join(BACKEND, 'src'));
const puts = []; const literal = [];
for (const f of files) {
  const s = readFileSync(f, 'utf8');
  for (const m of s.matchAll(/new PutObjectCommand\(\{([\s\S]*?)\}\)/g)) puts.push({ f, body: m[1] });
  if (/ACL\s*:\s*['"]public-read['"]/.test(s)) literal.push(f);
}
const svc = readFileSync(join(BACKEND, 'src', 'common', 'storage', 'storage.service.ts'), 'utf8');
const aclFromPolicy = /const acl\s*=\s*aclForClass\(/.test(svc) || /aclForClass\(classifyStorageKey\(/.test(svc);
check('S4', literal.length === 0 && puts.length >= 1 && puts.every((p) => /ACL:\s*acl\b/.test(p.body)) && aclFromPolicy,
  `${puts.length} PutObject call(s); literal public-read ACLs: ${literal.length}; ACL from aclForClass: ${aclFromPolicy}`);
const main = readFileSync(join(BACKEND, 'src', 'main.ts'), 'utf8');
const route = main.slice(main.indexOf("app.use('/uploads'"), main.indexOf("express.static(join(process.cwd(), 'uploads')"));
check('S5', route.length > 0 && /isStaticallyServable\(req\.path\)/.test(route) && /req\.method !== 'GET' && req\.method !== 'HEAD'/.test(route), 'the anonymous /uploads route is gated by isStaticallyServable and GET/HEAD');

const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `private storage check: ${failed.length} FAILED` : `private storage check: ${results.length}/${results.length} PASS`);
process.exit(failed.length ? 1 : 0);
