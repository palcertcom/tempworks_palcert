#!/usr/bin/env node
// Phase 7B operator toolkit — object-storage METADATA assessment (items 19,
// 20 and the backup-bucket part of 22; README §7, PROVIDER-CHECKLIST.md).
//
//   node assess-storage.mjs --storage=<storage-target.json> --out=<evidence dir>
//
// Read-only by construction: the S3 client is wrapped so that only these
// operations can be sent — ListObjectsV2, GetBucketPolicy, GetBucketAcl,
// GetBucketCors, GetObjectAcl. GetObject (content), HeadObject, Put*, Delete*,
// Copy* and every other command are refused before any request is made.
// No object is downloaded; no setting is changed.
//
// Credentials: a read-only key, from PHASE7B_S3_ACCESS_KEY_ID /
// PHASE7B_S3_SECRET_ACCESS_KEY (set for this one process by the launcher's
// hidden prompt and removed from the environment on read). Never an
// argument, never a file in the repository.
//
// Output (sanitized): counts per storage class (src/common/storage/
// storage-asset-policy.ts, the application's own classifier, transpiled in
// memory) × ACL; bucket policy / ACL / CORS summary; backup-bucket metadata.
// No object key is written anywhere — not even to the raw area.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { BACKEND, Refusal, TOOLKIT_NAME, TOOLKIT_VERSION, toolkitRevision, evidenceDir, writeJson, parseArgs, require, scrub } from './lib/core.mjs';

export const ALLOWED_S3_COMMANDS = new Set(['ListObjectsV2Command', 'GetBucketPolicyCommand', 'GetBucketAclCommand', 'GetBucketCorsCommand', 'GetObjectAclCommand']);
const PUBLIC_GROUPS = ['http://acs.amazonaws.com/groups/global/AllUsers', 'http://acs.amazonaws.com/groups/global/AuthenticatedUsers'];

let policyMod = null;
/** The application's storage classifier (no imports; transpiled in memory, nothing else loaded). */
export function storagePolicy() {
  if (policyMod) return policyMod;
  const ts = require('typescript');
  const file = join(BACKEND, 'src', 'common', 'storage', 'storage-asset-policy.ts');
  const js = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 } }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function (exports, require, module, __filename, __dirname) {${js}\n})`, { filename: file })(module.exports, () => { throw new Error('storage-asset-policy must not import'); }, module, file, dirname(file));
  policyMod = module.exports;
  return policyMod;
}

/** Wrap an S3 client so that only the allow-listed read-only metadata commands can be sent. */
export function readOnlyS3(client) {
  return {
    async send(cmd) {
      const name = cmd?.constructor?.name;
      if (!ALLOWED_S3_COMMANDS.has(name)) throw new Refusal('S3_COMMAND_REFUSED', { command: name ?? 'unknown' });
      return client.send(cmd);
    },
  };
}

export function aclClass(grants = []) {
  let publicRead = false; let publicWrite = false;
  for (const g of grants) {
    const uri = g?.Grantee?.URI;
    if (!uri || !PUBLIC_GROUPS.includes(uri)) continue;
    if (['READ', 'FULL_CONTROL'].includes(g.Permission)) publicRead = true;
    if (['WRITE', 'WRITE_ACP', 'FULL_CONTROL'].includes(g.Permission)) publicWrite = true;
  }
  return { publicRead, publicWrite };
}

export function policySummary(text) {
  if (!text) return { present: false, statements: 0, publicReadStatements: 0, publicWriteStatements: 0 };
  let doc; try { doc = JSON.parse(text); } catch { return { present: true, parseable: false, statements: null, publicReadStatements: null }; }
  const st = Array.isArray(doc.Statement) ? doc.Statement : doc.Statement ? [doc.Statement] : [];
  const pub = (s) => s.Effect === 'Allow' && (s.Principal === '*' || s.Principal?.AWS === '*' || (Array.isArray(s.Principal?.AWS) && s.Principal.AWS.includes('*')));
  const acts = (s) => (Array.isArray(s.Action) ? s.Action : [s.Action]).map((a) => String(a).toLowerCase());
  return {
    present: true, parseable: true, statements: st.length,
    publicReadStatements: st.filter((s) => pub(s) && acts(s).some((a) => a === 's3:*' || a === 's3:getobject' || a === '*')).length,
    publicWriteStatements: st.filter((s) => pub(s) && acts(s).some((a) => a === 's3:*' || a === '*' || a.startsWith('s3:put') || a.startsWith('s3:delete'))).length,
    conditioned: st.filter((s) => s.Condition).length,
  };
}

const commands = () => require('@aws-sdk/client-s3');
const optional = async (fn) => { try { return { ok: true, v: await fn() }; } catch (e) { if (e instanceof Refusal) throw e; const code = e?.name ?? e?.Code ?? e?.code ?? 'Error'; return { ok: false, code: String(code).slice(0, 40) }; } };

/** Assess one bucket; `s3` must be a readOnlyS3-wrapped client. */
export async function assessStorage(s3, cfg) {
  const C = commands(); const pol = storagePolicy();
  const out = { bucket: null, listing: null, backupBucket: null };
  // Bucket-level settings.
  const policy = await optional(() => s3.send(new C.GetBucketPolicyCommand({ Bucket: cfg.bucket })));
  const acl = await optional(() => s3.send(new C.GetBucketAclCommand({ Bucket: cfg.bucket })));
  const cors = await optional(() => s3.send(new C.GetBucketCorsCommand({ Bucket: cfg.bucket })));
  const corsRules = cors.ok ? cors.v.CORSRules ?? [] : [];
  out.bucket = {
    policy: policy.ok ? policySummary(policy.v.Policy) : policy.code === 'NoSuchBucketPolicy' ? policySummary(null) : { status: 'NOT_READ', code: policy.code },
    acl: acl.ok ? aclClass(acl.v.Grants) : { status: 'NOT_READ', code: acl.code },
    cors: cors.ok ? { rules: corsRules.length, wildcardOrigin: corsRules.some((r) => (r.AllowedOrigins ?? []).includes('*')), writeMethods: corsRules.some((r) => (r.AllowedMethods ?? []).some((m) => ['PUT', 'POST', 'DELETE'].includes(m))) } : cors.code === 'NoSuchCORSConfiguration' ? { rules: 0 } : { status: 'NOT_READ', code: cors.code },
  };
  out.bucket.incomplete = [out.bucket.policy, out.bucket.acl, out.bucket.cors].some((x) => x.status === 'NOT_READ');

  // Listing (keys are classified in memory and dropped).
  const classes = {}; let objects = 0; let truncated = false; let token; let aclChecked = 0; let aclUnknown = 0;
  const maxObjects = cfg.maxObjects ?? 200000; const maxAcl = cfg.maxAclChecks ?? 20000;
  const pending = [];
  do {
    const page = await s3.send(new C.ListObjectsV2Command({ Bucket: cfg.bucket, Prefix: cfg.prefix || undefined, ContinuationToken: token, MaxKeys: 1000 }));
    for (const o of page.Contents ?? []) {
      if (objects >= maxObjects) { truncated = true; break; }
      objects++;
      const cls = pol.classifyStorageKey(o.Key);
      classes[cls] ??= { total: 0, publicRead: 0, private: 0, aclUnknown: 0, bytes: 0 };
      classes[cls].total++; classes[cls].bytes += Number(o.Size ?? 0);
      // ACL reads: every non-public-asset object first (the ones that must be private), within the bound.
      if (cls !== 'public-asset' && aclChecked + pending.length < maxAcl) pending.push({ key: o.Key, cls });
      else if (cls !== 'public-asset') { classes[cls].aclUnknown++; aclUnknown++; }
    }
    // Resolve the page's ACL reads with bounded concurrency, then drop the keys.
    while (pending.length) {
      const batch = pending.splice(0, 8);
      await Promise.all(batch.map(async (x) => {
        const r = await optional(() => s3.send(new C.GetObjectAclCommand({ Bucket: cfg.bucket, Key: x.key })));
        aclChecked++;
        if (!r.ok) { classes[x.cls].aclUnknown++; aclUnknown++; return; }
        if (aclClass(r.v.Grants).publicRead) classes[x.cls].publicRead++; else classes[x.cls].private++;
      }));
    }
    token = page.IsTruncated && !truncated ? page.NextContinuationToken : undefined;
  } while (token);
  out.listing = { objects, truncated, maxObjects, aclChecked, aclUnknown, maxAclChecks: maxAcl, classes, classifier: 'src/common/storage/storage-asset-policy.ts classifyStorageKey', note: 'object keys are never written' };

  // Backup bucket / prefix: metadata of the newest object only.
  if (cfg.backupBucket) {
    let newest = null; let n = 0; let bytes = 0; let t2;
    do {
      const page = await s3.send(new C.ListObjectsV2Command({ Bucket: cfg.backupBucket, Prefix: cfg.backupPrefix || undefined, ContinuationToken: t2, MaxKeys: 1000 }));
      for (const o of page.Contents ?? []) { n++; bytes += Number(o.Size ?? 0); if (!newest || new Date(o.LastModified) > new Date(newest.LastModified)) newest = o; }
      t2 = page.IsTruncated && n < maxObjects ? page.NextContinuationToken : undefined;
    } while (t2);
    let publicRead = null;
    if (newest) { const r = await optional(() => s3.send(new C.GetObjectAclCommand({ Bucket: cfg.backupBucket, Key: newest.Key }))); publicRead = r.ok ? aclClass(r.v.Grants).publicRead : null; }
    const bpol = cfg.backupBucket !== cfg.bucket ? await optional(() => s3.send(new C.GetBucketPolicyCommand({ Bucket: cfg.backupBucket }))) : null;
    out.backupBucket = {
      objects: n, totalBytes: bytes,
      newest: newest ? { lastModified: new Date(newest.LastModified).toISOString(), ageHours: Math.round((Date.now() - new Date(newest.LastModified)) / 36e5), sizeBytes: Number(newest.Size ?? 0) } : null,
      publicRead, policy: bpol ? (bpol.ok ? policySummary(bpol.v.Policy) : bpol.code === 'NoSuchBucketPolicy' ? policySummary(null) : { status: 'NOT_READ', code: bpol.code }) : 'same bucket',
      note: 'metadata only: nothing downloaded, copied or restored',
    };
  }
  return out;
}

export function loadStorageTarget(path) {
  if (!path) throw new Refusal('STORAGE_TARGET_REQUIRED');
  const t = JSON.parse(readFileSync(path, 'utf8'));
  for (const k of Object.keys(t)) if (/secret|password|token|credential/i.test(k) || /^accessKey/i.test(k)) throw new Refusal('STORAGE_TARGET_CONTAINS_CREDENTIAL_FIELD', { field: k });
  if (t.kind !== 'tempworks-phase7b-storage' || t.version !== 1) throw new Refusal('STORAGE_TARGET_KIND');
  for (const f of ['environment', 'endpoint', 'region', 'bucket']) if (!t[f]) throw new Refusal('STORAGE_TARGET_FIELD_MISSING', { field: f });
  if (!/^https:\/\//.test(t.endpoint)) throw new Refusal('STORAGE_ENDPOINT_NOT_HTTPS');
  return t;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  for (const k of Object.keys(args)) if (/key|secret|token|pass/i.test(k)) throw new Refusal('CREDENTIAL_ARGUMENT_REFUSED', { argument: `--${k}` });
  const cfg = loadStorageTarget(args.storage);
  const out = evidenceDir(args.out);
  const id = process.env.PHASE7B_S3_ACCESS_KEY_ID; const secret = process.env.PHASE7B_S3_SECRET_ACCESS_KEY;
  delete process.env.PHASE7B_S3_ACCESS_KEY_ID; delete process.env.PHASE7B_S3_SECRET_ACCESS_KEY;
  if (!id || !secret) throw new Refusal('STORAGE_CREDENTIAL_MISSING', { note: 'run through the launcher (hidden prompt); use a READ-ONLY key' });
  const { S3Client } = commands();
  const s3 = readOnlyS3(new S3Client({ endpoint: cfg.endpoint, region: cfg.region, credentials: { accessKeyId: id, secretAccessKey: secret }, forcePathStyle: cfg.forcePathStyle === true }));
  const startedAt = new Date().toISOString();
  let res; let complete = true;
  try { res = await assessStorage(s3, cfg); } catch (e) {
    if (e instanceof Refusal) throw e;
    complete = false; res = { failure: { code: String(e?.name ?? e?.code ?? 'Error').slice(0, 40), reason: scrub(e?.message, [id, secret]).slice(0, 160) } };
  }
  if (res.listing?.truncated || res.listing?.aclUnknown || res.bucket?.incomplete) complete = false;
  writeJson(join(out, 'parts', 'storage.json'), { kind: 'tempworks-phase7b-part', part: 'storage', toolkit: { name: TOOLKIT_NAME, version: TOOLKIT_VERSION, revision: toolkitRevision() }, evidenceClass: cfg.environment === 'synthetic' ? 'SYNTHETIC_LOCAL' : 'OPERATIONAL_READ_ONLY', provider: cfg.provider ?? 'unconfirmed', startedAt, finishedAt: new Date().toISOString(), complete, ...res });
  process.stdout.write(`storage: ${complete ? 'COMPLETE' : 'INCOMPLETE'} — objects ${res.listing?.objects ?? 0}${res.listing?.truncated ? ' (truncated)' : ''}, ACL read ${res.listing?.aclChecked ?? 0}, unknown ${res.listing?.aclUnknown ?? 0}${res.failure ? `; failure ${res.failure.code}` : ''}\n`);
  return complete ? 0 : 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => { process.exitCode = c; }).catch((e) => { process.stdout.write(`${e instanceof Refusal ? 'REFUSED' : 'ERROR'}: ${e.code ?? ''} ${scrub(JSON.stringify(e.detail ?? e.message ?? ''))}\n`); process.exitCode = e instanceof Refusal ? 3 : 4; });
}
