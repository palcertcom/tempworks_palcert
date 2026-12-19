#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// spaces-sync.mjs — object-storage side of the DR toolkit.
//
// Reuses @aws-sdk/client-s3 (already a backend dependency) to:
//   download <destDir>    mirror every object in the app bucket into destDir,
//                         printing uploads.manifest.json (key/size/sha256/etag)
//                         to stdout. Used by backup.sh when driver=spaces.
//   upload   <srcDir> [--manifest <uploads.manifest.json>] [--report <file>]
//                         push every file under srcDir back to the app bucket,
//                         preserving keys, bytes and content metadata, with the
//                         ACL of the object's STORAGE CLASS (Phase 7A, RR-01):
//                         see `upload` below. Used by restore.sh when
//                         driver=spaces.
//   offsite-put <file>    upload a DR package/tarball to the OFFSITE backup
//                         bucket (private). Used by backup.sh --offsite.
//
// App bucket env:    DO_SPACES_ENDPOINT/REGION/BUCKET/ACCESS_KEY/SECRET_KEY
// Offsite bucket env: BACKUP_SPACES_ENDPOINT/REGION/BUCKET/ACCESS_KEY/SECRET_KEY
//                     (falls back to DO_SPACES_* for endpoint/region/creds,
//                      BACKUP_SPACES_PREFIX default "dr/")
// ─────────────────────────────────────────────────────────────────────────────
import {
  S3Client, ListObjectsV2Command, GetObjectCommand, PutObjectCommand,
  HeadObjectCommand, GetObjectAclCommand,
} from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile, readFile, stat, lstat } from 'node:fs/promises';
import { readdir } from 'node:fs/promises';
import { join, dirname, relative, extname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const die = (m) => { console.error(`[spaces-sync] ${m}`); process.exit(1); };

const pathStyle = (v) => v === '1' || v === 'true';

function appClient() {
  for (const k of ['DO_SPACES_ENDPOINT', 'DO_SPACES_REGION', 'DO_SPACES_BUCKET', 'DO_SPACES_ACCESS_KEY', 'DO_SPACES_SECRET_KEY'])
    if (!process.env[k]) die(`missing env ${k}`);
  return {
    bucket: process.env.DO_SPACES_BUCKET,
    client: new S3Client({
      endpoint: process.env.DO_SPACES_ENDPOINT,
      region: process.env.DO_SPACES_REGION,
      credentials: { accessKeyId: process.env.DO_SPACES_ACCESS_KEY, secretAccessKey: process.env.DO_SPACES_SECRET_KEY },
      // Virtual-hosted for DO Spaces/AWS; path-style for MinIO/other S3-compatibles.
      forcePathStyle: pathStyle(process.env.DO_SPACES_FORCE_PATH_STYLE),
    }),
  };
}

function offsiteClient() {
  const endpoint = process.env.BACKUP_SPACES_ENDPOINT || process.env.DO_SPACES_ENDPOINT;
  const region = process.env.BACKUP_SPACES_REGION || process.env.DO_SPACES_REGION;
  const bucket = process.env.BACKUP_SPACES_BUCKET;
  const accessKeyId = process.env.BACKUP_SPACES_ACCESS_KEY || process.env.DO_SPACES_ACCESS_KEY;
  const secretAccessKey = process.env.BACKUP_SPACES_SECRET_KEY || process.env.DO_SPACES_SECRET_KEY;
  if (!bucket) die('missing env BACKUP_SPACES_BUCKET (offsite target not configured)');
  if (!endpoint || !region || !accessKeyId || !secretAccessKey) die('offsite credentials/endpoint incomplete');
  return {
    bucket,
    prefix: (process.env.BACKUP_SPACES_PREFIX || 'dr/').replace(/^\/+|\/+$/g, '') + '/',
    client: new S3Client({
      endpoint, region, credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: pathStyle(process.env.BACKUP_SPACES_FORCE_PATH_STYLE || process.env.DO_SPACES_FORCE_PATH_STYLE),
    }),
  };
}

const CT = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.gif': 'image/gif', '.webp': 'image/webp', '.txt': 'text/plain', '.csv': 'text/csv',
};
const sha256File = async (p) => new Promise((res, rej) => {
  const h = createHash('sha256'); const s = createReadStream(p);
  s.on('data', (d) => h.update(d)); s.on('end', () => res(h.digest('hex'))); s.on('error', rej);
});
async function* walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p); else yield p;
  }
}
const streamToFile = async (body, dest) => {
  await mkdir(dirname(dest), { recursive: true });
  const chunks = [];
  for await (const c of body) chunks.push(c);
  await writeFile(dest, Buffer.concat(chunks));
};

async function download(destDir) {
  const { client, bucket } = appClient();
  await mkdir(destDir, { recursive: true });
  const files = []; const vanished = []; let token;
  do {
    const out = await client.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }));
    for (const o of out.Contents || []) {
      if (!o.Key || o.Key.endsWith('/')) continue;
      const dest = join(destDir, o.Key);
      let got;
      try {
        got = await client.send(new GetObjectCommand({ Bucket: bucket, Key: o.Key }));
      } catch (e) {
        // Listed, then deleted before we could fetch it (e.g. the app purged
        // a replaced photo mid-backup). Not fatal here: if the database
        // snapshot references it, refcheck.py detects it and the capture is
        // retried; otherwise it was already unreferenced.
        if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) { vanished.push(o.Key); continue; }
        throw e;
      }
      await streamToFile(got.Body, dest);
      // Token = ETag of the bytes we actually fetched (GetObject), compared by
      // refcheck with the pre-snapshot listing to detect overwrites.
      // Phase 7A: content metadata needed for a faithful restore. The object
      // ACL is deliberately NOT recorded: a restore derives it from the key's
      // storage class (RR-01), never from a historical (possibly public) ACL.
      const metadata = {};
      for (const [k, v] of Object.entries(got.Metadata || {})) if (/^tw-[a-z0-9-]{1,40}$/.test(k)) metadata[k] = String(v).slice(0, 200);
      files.push({
        key: o.Key, size: Number((await stat(dest)).size), sha256: await sha256File(dest), etag: (got.ETag || o.ETag || '').replace(/"/g, ''),
        ...(got.ContentType ? { contentType: got.ContentType } : {}), ...(Object.keys(metadata).length ? { metadata } : {}),
      });
    }
    token = out.IsTruncated ? out.NextContinuationToken : undefined;
  } while (token);
  process.stdout.write(JSON.stringify({ driver: 'spaces', bucket, count: files.length, files, vanishedDuringCapture: vanished }));
  console.error(`[spaces-sync] downloaded ${files.length} object(s) from ${bucket}${vanished.length ? `; ${vanished.length} vanished during capture (left to refcheck)` : ''}`);
}

// ── Phase 7A (RR-01): class-correct restore ACLs ────────────────────────────
// The restore path used to re-upload EVERY object `public-read`, which would
// re-expose every confidential document and personal image on a DR restore.
// The ACL is now derived from the object key by the application's own
// storage policy (src/common/storage/storage-asset-policy.ts, compiled to
// dist/ — the same module StorageService.uploadFile uses), never from the
// backup, the file extension, the MIME type or any recorded historical ACL:
//   confidential, personal image, unknown key  → private
//   approved public asset (logos, branding)    → public-read
// The policy module is loaded from a FIXED path; if it is missing the
// restore refuses to run (there is no built-in fallback that could drift).
const POLICY_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../dist/src/common/storage/storage-asset-policy.js');
function storagePolicy() {
  let m;
  try { m = createRequire(import.meta.url)(POLICY_PATH); } catch (e) {
    die(`storage asset policy not available (${POLICY_PATH}): build the backend first (npm run build). Refusing to restore objects without it.`);
  }
  if (typeof m.classifyStorageKey !== 'function' || typeof m.aclForClass !== 'function') die('storage asset policy module is incomplete');
  return m;
}

const ALL_USERS = 'http://acs.amazonaws.com/groups/global/AllUsers';
const AUTH_USERS = 'http://acs.amazonaws.com/groups/global/AuthenticatedUsers';
/** 'public' when any grant gives a group (anyone / any account) access. */
function aclVisibility(grants = []) {
  return grants.some((g) => [ALL_USERS, AUTH_USERS].includes(g?.Grantee?.URI)) ? 'public' : 'private';
}

const isLoopbackEndpoint = (ep) => {
  try { const h = new URL(ep).hostname.replace(/^\[|\]$/g, ''); return h === 'localhost' || h === '::1' || /^127\./.test(h); } catch { return false; }
};

/**
 * The restore target must be named explicitly: DR_RESTORE_TARGET_BUCKET must
 * equal DO_SPACES_BUCKET (restore.sh sets it from --storage-target-bucket).
 * With DR_LOCAL_ONLY=1 (the local drill), the endpoint must be loopback, so a
 * local test run can never write to a provider bucket.
 */
function assertRestoreTarget(bucket) {
  const confirm = process.env.DR_RESTORE_TARGET_BUCKET || '';
  if (!confirm) die('restore target not confirmed: set DR_RESTORE_TARGET_BUCKET (restore.sh --storage-target-bucket) to the recovery bucket name');
  if (confirm !== bucket) die(`restore target mismatch: DR_RESTORE_TARGET_BUCKET='${confirm}' but DO_SPACES_BUCKET='${bucket}'`);
  if (process.env.DR_LOCAL_ONLY === '1' && !isLoopbackEndpoint(process.env.DO_SPACES_ENDPOINT || '')) die('DR_LOCAL_ONLY=1 but DO_SPACES_ENDPOINT is not a loopback address; refusing');
}

const SAFE_CT = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}(;\s*charset=[a-z0-9_-]{1,40})?$/i;

function parseFlags(argv) {
  const f = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--manifest') f.manifest = argv[++i];
    else if (argv[i] === '--report') f.report = argv[++i];
    else die(`unknown flag ${argv[i]}`);
  }
  return f;
}

async function collectFiles(srcDir) {
  const out = [];
  async function rec(dir) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      const st = await lstat(p);
      if (st.isSymbolicLink()) throw new Error(`refusing symbolic link in restore source: ${relative(srcDir, p)}`);
      if (st.isDirectory()) await rec(p);
      else if (st.isFile()) out.push(p);
      else throw new Error(`refusing non-regular file in restore source: ${relative(srcDir, p)}`);
    }
  }
  await rec(srcDir);
  return out.sort();
}

async function upload(srcDir, flags = {}) {
  const policy = storagePolicy();
  const { client, bucket } = appClient();
  assertRestoreTarget(bucket);
  const report = { bucket, total: 0, uploaded: 0, verified: 0, byClass: { confidential: 0, 'personal-image': 0, 'public-asset': 0 }, failures: [], complete: false };
  const writeReport = async () => { if (flags.report) await writeFile(flags.report, JSON.stringify(report, null, 2), { mode: 0o600 }); };
  let manifest = null;
  if (flags.manifest) {
    const m = JSON.parse(await readFile(flags.manifest, 'utf8'));
    manifest = new Map((m.files || []).map((f) => [f.key, f]));
  }
  const files = await collectFiles(srcDir);
  const keys = files.map((p) => relative(srcDir, p).split('\\').join('/'));
  report.total = keys.length;
  if (manifest) {
    const onDisk = new Set(keys);
    const missing = [...manifest.keys()].filter((k) => !onDisk.has(k));
    const extra = keys.filter((k) => !manifest.has(k));
    if (missing.length || extra.length) {
      report.failures.push({ stage: 'manifest', missing: missing.slice(0, 20), extra: extra.slice(0, 20), missingCount: missing.length, extraCount: extra.length });
      await writeReport();
      die(`restore source does not match the backup manifest (${missing.length} missing, ${extra.length} unexpected)`);
    }
  }
  for (let i = 0; i < files.length; i++) {
    const p = files[i]; const key = keys[i];
    try {
      const body = await readFile(p);
      const sha = createHash('sha256').update(body).digest('hex');
      const rec = manifest?.get(key);
      if (rec && rec.sha256 && rec.sha256 !== sha) throw new Error('checksum differs from the backup manifest');
      const cls = policy.classifyStorageKey(key);
      const acl = policy.aclForClass(cls);
      const ct = (rec?.contentType && SAFE_CT.test(rec.contentType)) ? rec.contentType : (CT[extname(p).toLowerCase()] || 'application/octet-stream');
      // Same rule as StorageService.uploadFile: private objects are always
      // downloaded as attachments; public assets may render inline.
      const disposition = acl === 'private' ? 'attachment' : (ct.startsWith('image/') || ct === 'application/pdf' ? 'inline' : 'attachment');
      const meta = { 'tw-sha256': sha };
      for (const [k, v] of Object.entries(rec?.metadata || {})) if (/^tw-[a-z0-9-]{1,40}$/.test(k) && typeof v === 'string' && k !== 'tw-sha256') meta[k] = v.slice(0, 200);
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: ct, ContentDisposition: disposition, ACL: acl, Metadata: meta }));
      report.uploaded++; report.byClass[cls]++;
      // Post-write verification: size, recorded checksum and effective ACL.
      const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      if (Number(head.ContentLength) !== body.length) throw new Error(`size after upload ${head.ContentLength} != ${body.length}`);
      if ((head.Metadata || {})['tw-sha256'] !== sha) throw new Error('checksum metadata missing after upload');
      const got = await client.send(new GetObjectAclCommand({ Bucket: bucket, Key: key }));
      const vis = aclVisibility(got.Grants);
      const want = acl === 'public-read' ? 'public' : 'private';
      if (vis !== want) throw new Error(`effective ACL is ${vis}, expected ${want} for class ${cls}`);
      report.verified++;
    } catch (e) {
      report.failures.push({ key, error: String(e?.message || e).slice(0, 300) });
      await writeReport();
      // Stop at the first failure: nothing after it was written. Re-running
      // the restore is idempotent (same key, same bytes, same ACL).
      die(`object restore FAILED at ${i + 1}/${files.length} (${key}): ${e?.message || e}. ${report.verified} object(s) restored and verified before it; re-run the restore after fixing the cause.`);
    }
  }
  report.complete = report.verified === report.total;
  await writeReport();
  process.stdout.write(JSON.stringify(report));
  console.error(`[spaces-sync] restored ${report.verified}/${report.total} object(s) to ${bucket} with class ACLs (confidential ${report.byClass.confidential}, personal-image ${report.byClass['personal-image']}, public-asset ${report.byClass['public-asset']})`);
  if (!report.complete) die('not every object was verified');
}

async function offsitePut(file) {
  const { client, bucket, prefix } = offsiteClient();
  const body = await readFile(file);
  const key = prefix + file.split('/').pop();
  // Phase 7A (RR-01): a backup archive is always PRIVATE, whatever the bucket default.
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'application/gzip', ACL: 'private' }));
  // Store the checksum sidecar alongside, if present.
  try {
    const sc = await readFile(`${file}.sha256`);
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: `${key}.sha256`, Body: sc, ContentType: 'text/plain', ACL: 'private' }));
  } catch { /* no sidecar */ }
  // Emit the object location so callers can record it.
  process.stdout.write(JSON.stringify({ bucket, key, location: `s3://${bucket}/${key}` }));
  console.error(`[spaces-sync] offsite put s3://${bucket}/${key}`);
}

const streamToBuffer = async (body) => {
  const chunks = [];
  for await (const c of body) chunks.push(c);
  return Buffer.concat(chunks);
};

// Download a single offsite object (by key or bare basename) to a local file.
async function offsiteGet(key, dest) {
  const { client, bucket, prefix } = offsiteClient();
  const realKey = key.includes('/') ? key : prefix + key;
  const got = await client.send(new GetObjectCommand({ Bucket: bucket, Key: realKey }));
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, await streamToBuffer(got.Body));
  console.error(`[spaces-sync] offsite get s3://${bucket}/${realKey} -> ${dest}`);
}

// Independently verify the offsite copy: download it and compare its SHA-256
// to the local artifact (and to the stored .sha256 sidecar if present).
// Exits non-zero on any mismatch so an incomplete/corrupt offsite copy is
// never treated as a verified backup.
async function offsiteVerify(localArtifact) {
  const { client, bucket, prefix } = offsiteClient();
  const key = prefix + localArtifact.split('/').pop();
  const localSha = await sha256File(localArtifact);
  const got = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const buf = await streamToBuffer(got.Body);
  const remoteSha = createHash('sha256').update(buf).digest('hex');
  let sidecar = null;
  try {
    const sc = await client.send(new GetObjectCommand({ Bucket: bucket, Key: `${key}.sha256` }));
    sidecar = (await streamToBuffer(sc.Body)).toString().trim().split(/\s+/)[0];
  } catch { /* no sidecar */ }
  // Phase 7A (RR-01): the offsite archive must not be publicly readable.
  const acl = aclVisibility((await client.send(new GetObjectAclCommand({ Bucket: bucket, Key: key }))).Grants);
  const ok = remoteSha === localSha && (!sidecar || sidecar === remoteSha) && acl === 'private';
  process.stdout.write(JSON.stringify({ bucket, key, localSha, remoteSha, sidecar, acl, verified: ok, bytes: buf.length }));
  console.error(`[spaces-sync] offsite verify s3://${bucket}/${key}: ${ok ? 'OK' : 'MISMATCH'}`);
  if (!ok) process.exit(3);
}

// Change tokens for every object (key -> ETag), taken BEFORE the database
// snapshot so an overwrite between snapshot and capture is detectable.
async function listTokens() {
  const { client, bucket } = appClient();
  const tokens = {}; let token;
  do {
    const out = await client.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }));
    for (const o of out.Contents || []) if (o.Key && !o.Key.endsWith('/')) tokens[o.Key] = (o.ETag || '').replace(/"/g, '');
    token = out.IsTruncated ? out.NextContinuationToken : undefined;
  } while (token);
  process.stdout.write(JSON.stringify(tokens));
}

const [cmd, arg, arg2, ...rest] = process.argv.slice(2);
try {
  if (cmd === 'download') await download(arg || die('download needs <destDir>'));
  else if (cmd === 'upload') await upload(arg || die('upload needs <srcDir>'), parseFlags([arg2, ...rest].filter((x) => x !== undefined)));
  else if (cmd === 'offsite-put') await offsitePut(arg || die('offsite-put needs <file>'));
  else if (cmd === 'offsite-get') await offsiteGet(arg || die('offsite-get needs <key>'), arg2 || die('offsite-get needs <dest>'));
  else if (cmd === 'list-tokens') await listTokens();
  else if (cmd === 'offsite-verify') await offsiteVerify(arg || die('offsite-verify needs <localArtifact>'));
  else die(`unknown command '${cmd}' (download|upload|offsite-put|offsite-get|offsite-verify)`);
} catch (e) { die(e?.message || String(e)); }
