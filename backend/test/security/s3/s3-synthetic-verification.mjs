#!/usr/bin/env node
// Phase 1.2 (A9 / SEC-16) — synthetic verification of the compiled
// StorageService against an ISOLATED, LOCAL S3-compatible endpoint.
//
//   node test/security/s3/s3-synthetic-verification.mjs --moto <path-to-moto_server>
//
// Safety (fail-closed):
//   * the endpoint is started here, on 127.0.0.1 only, on a random port; no
//     other endpoint can be given; no cloud credential is read (env -i style:
//     the child environment is built from scratch with dummy credentials);
//   * the bucket name is generated (`secfix-synthetic-<random>`);
//   * the data is synthetic bytes; nothing leaves the machine;
//   * the emulator process is stopped at the end.
//
// What is verified (outcomes are printed as PASS / FAIL / NOT_VERIFIABLE):
//   1. a confidential document key is written with a PRIVATE ACL (no AllUsers grant);
//   2. a personal image (employee photo, user avatar) is written PRIVATE (BD-46);
//   3. an approved public asset (agency logo) is written public-read;
//   4. the authenticated read path (readStoredFile via the S3 API) returns the bytes of a private object;
//   5. the content headers (Content-Disposition attachment for confidential) are set;
//   6. deleteNow removes an object;
//   7. anonymous GET of a private object's public URL is refused —
//      NOT_VERIFIABLE when the emulator does not enforce ACLs on anonymous
//      requests (moto does not); that check needs a real provider bucket.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import http from 'node:http';
import { BACKEND_DIR } from '../lib/paths.mjs';

const args = process.argv.slice(2);
const motoBin = args[args.indexOf('--moto') + 1];
if (!args.includes('--moto') || !motoBin) { console.error('usage: --moto <path-to-moto_server>'); process.exit(2); }

const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
const port = await freePort();
const endpoint = `http://127.0.0.1:${port}`;
const bucket = `secfix-synthetic-${randomBytes(4).toString('hex')}`;

const moto = spawn(motoBin, ['-H', '127.0.0.1', '-p', String(port)], {
  env: { PATH: process.env.PATH, HOME: '/nonexistent', AWS_ACCESS_KEY_ID: 'secfix-dummy', AWS_SECRET_ACCESS_KEY: 'secfix-dummy' },
  stdio: ['ignore', 'ignore', 'pipe'],
});
const stop = () => { try { moto.kill('SIGTERM'); } catch { /* gone */ } };
process.on('exit', stop);

const results = [];
const record = (id, outcome, detail = '') => { results.push({ id, outcome, detail }); console.log(`${outcome.padEnd(15)} ${id}${detail ? ' — ' + detail : ''}`); };

try {
  for (let i = 0; i < 60; i++) {
    const up = await new Promise((r) => http.get(`${endpoint}/`, (res) => { res.resume(); r(true); }).on('error', () => r(false)));
    if (up) break;
    await new Promise((r) => setTimeout(r, 250));
    if (i === 59) throw new Error('emulator did not start');
  }

  // The child-process environment of THIS process is irrelevant: StorageService
  // reads process.env, which is replaced here before the module is loaded.
  for (const k of Object.keys(process.env)) if (/^(AWS_|DO_SPACES_|UPLOAD_)/.test(k)) delete process.env[k];
  Object.assign(process.env, {
    UPLOAD_STORAGE_DRIVER: 'spaces',
    DO_SPACES_ENDPOINT: endpoint,
    DO_SPACES_REGION: 'us-east-1',
    DO_SPACES_BUCKET: bucket,
    DO_SPACES_ACCESS_KEY: 'secfix-dummy',
    DO_SPACES_SECRET_KEY: 'secfix-dummy',
    DO_SPACES_PUBLIC_URL: `${endpoint}/${bucket}`,
    DO_SPACES_FORCE_PATH_STYLE: '1',
  });
  const req = createRequire(join(BACKEND_DIR, 'package.json'));
  const { S3Client, CreateBucketCommand, GetObjectAclCommand, HeadObjectCommand } = req('@aws-sdk/client-s3');
  const { StorageService } = req(join(BACKEND_DIR, 'dist', 'src', 'common', 'storage', 'storage.service.js'));
  const admin = new S3Client({ endpoint, region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: 'secfix-dummy', secretAccessKey: 'secfix-dummy' } });
  await admin.send(new CreateBucketCommand({ Bucket: bucket }));
  const storage = new StorageService();
  if (typeof storage.onModuleInit === 'function') await storage.onModuleInit();

  const isPublic = async (key) => {
    const acl = await admin.send(new GetObjectAclCommand({ Bucket: bucket, Key: key }));
    return (acl.Grants || []).some((g) => /AllUsers/.test(g.Grantee?.URI || '') && /READ|FULL_CONTROL/.test(g.Permission || ''));
  };
  const keyOf = (u) => u.key ?? String(u.url).slice(`${endpoint}/${bucket}/`.length);

  const doc = await storage.uploadFile(Buffer.from('%PDF-1.4 secfix synthetic confidential'), { keyPrefix: 'documents/EMPLOYEE/secfix-synthetic/Passport', contentType: 'application/pdf', originalName: 'p.pdf' });
  record('S3-CONFIDENTIAL-PRIVATE-ACL', (await isPublic(keyOf(doc))) ? 'FAIL' : 'PASS', keyOf(doc).split('/').slice(0, 2).join('/') + '/…');

  const photo = await storage.uploadFile(Buffer.from('89504e470d0a1a0a', 'hex'), { keyPrefix: 'employees/secfix-synthetic/photos', contentType: 'image/png', originalName: 'p.png', inline: true });
  const avatar = await storage.uploadFile(Buffer.from('89504e470d0a1a0a', 'hex'), { keyPrefix: 'users/secfix-synthetic/avatars', contentType: 'image/png', originalName: 'a.png', inline: true });
  const personalPublic = (await isPublic(keyOf(photo))) || (await isPublic(keyOf(avatar)));
  record('S3-PERSONAL-IMAGE-PRIVATE-ACL', personalPublic ? 'FAIL' : 'PASS', 'employee photo + user avatar');

  const logo = await storage.uploadFile(Buffer.from('89504e470d0a1a0a', 'hex'), { keyPrefix: 'agencies/secfix-synthetic/logos', contentType: 'image/png', originalName: 'l.png', inline: true });
  record('S3-PUBLIC-ASSET-PUBLIC-READ', (await isPublic(keyOf(logo))) ? 'PASS' : 'FAIL', 'agency logo');

  const bytes = await storage.readStoredFile(doc.url, { maxBytes: 1024 * 1024 });
  record('S3-AUTHENTICATED-READ', Buffer.isBuffer(bytes) && bytes.toString().includes('secfix synthetic confidential') ? 'PASS' : 'FAIL');

  const head = await admin.send(new HeadObjectCommand({ Bucket: bucket, Key: keyOf(doc) }));
  record('S3-CONFIDENTIAL-DISPOSITION', /attachment/i.test(head.ContentDisposition || '') ? 'PASS' : 'FAIL', `Content-Disposition: ${head.ContentDisposition}`);

  const anonGet = (url) => new Promise((r) => http.get(url, (res) => { res.resume(); r(res.statusCode); }).on('error', () => r(0)));
  const anonDoc = await anonGet(doc.url);
  const anonPhoto = await anonGet(photo.url);
  const anonLogo = await anonGet(logo.url);
  // Meaningful only when the emulator serves a public-read object
  // anonymously (positive control) — otherwise a 403 proves nothing.
  const enforces = anonLogo === 200;
  record('S3-ANONYMOUS-GET-REFUSED',
    !enforces ? 'NOT_VERIFIABLE' : (anonDoc === 403 && anonPhoto === 403 ? 'PASS' : 'FAIL'),
    `anonymous GET: confidential ${anonDoc}, personal image ${anonPhoto}, public logo (control) ${anonLogo}${enforces ? '' : ' — the emulator does not serve public-read objects anonymously, so ACL enforcement cannot be observed here; verify on an isolated provider bucket'}`);

  await storage.deleteNow(doc.url);
  let gone = false;
  try { await admin.send(new HeadObjectCommand({ Bucket: bucket, Key: keyOf(doc) })); } catch { gone = true; }
  record('S3-DELETE', gone ? 'PASS' : 'FAIL');
} catch (err) {
  record('S3-HARNESS', 'BLOCKED', String(err?.message ?? err).slice(0, 300));
} finally {
  stop();
}
const fail = results.some((r) => r.outcome === 'FAIL' || r.outcome === 'BLOCKED');
console.log(`\nsummary: ${results.filter((r) => r.outcome === 'PASS').length} PASS, ${results.filter((r) => r.outcome === 'FAIL').length} FAIL, ${results.filter((r) => r.outcome === 'NOT_VERIFIABLE').length} NOT_VERIFIABLE, ${results.filter((r) => r.outcome === 'BLOCKED').length} BLOCKED`);
process.exit(fail ? 1 : 0);
