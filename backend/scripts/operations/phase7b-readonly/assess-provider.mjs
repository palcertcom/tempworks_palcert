#!/usr/bin/env node
// Phase 7B operator toolkit — provider METADATA (items 1, 8, 9 [instance
// count], 21, 22 [managed backups]; PROVIDER-CHECKLIST.md).
//
//   node assess-provider.mjs --out=<evidence dir> [--provider=digitalocean] [--bucket=<name>] [--environment=production|synthetic]
//
// This script makes NO network call and holds NO credential. The operator
// exports read-only views with the provider's own CLI or console (commands
// in PROVIDER-CHECKLIST.md, run with a read-only token) into
// <out>/raw/provider/, and this script reduces them to a sanitized summary:
//
//   app.json          doctl apps get <app-id> -o json
//   deployments.json  doctl apps list-deployments <app-id> -o json
//   databases.txt     doctl databases list --format ID,Name,Engine,Version,NumNodes,Region,Status,Size --no-header
//                     (NOT "-o json": the JSON form contains connection credentials)
//   db-backups.json   doctl databases backups <db-id> -o json
//   cdn.json          doctl compute cdn list -o json
//
// Environment variables: values are kept ONLY for an allow-list of
// non-secret names; for secret names only presence and the provider's type
// (SECRET = encrypted at rest; GENERAL = plain text, a finding); every other
// name is kept as a name. Encrypted values ("EV[...]") are never copied.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Refusal, TOOLKIT_NAME, TOOLKIT_VERSION, toolkitRevision, evidenceDir, writeJson, parseArgs } from './lib/core.mjs';

export const SECRET_NAMES = ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'JWT_REFRESH_DIGEST_SECRET', 'FINANCE_PREVIEW_SECRET', 'DATABASE_URL', 'DIRECT_URL',
  'DO_SPACES_ACCESS_KEY', 'DO_SPACES_SECRET_KEY', 'BACKUP_SPACES_ACCESS_KEY', 'BACKUP_SPACES_SECRET_KEY', 'RECAPTCHA_SECRET_KEY', 'RESEND_API_KEY', 'SMTP_PASSWORD', 'SMTP_PASS'];
export const VALUE_ALLOWLIST = ['NODE_ENV', 'TENANT_LOGIN_REQUIRED', 'TENANT_PRISMA_PILOT_MODULES', 'TENANT_PRISMA_PILOT_ENABLED', 'TENANT_SAFE_REPORTS_ENABLED',
  'PLATFORM_ADMIN_HTTP_ENABLED', 'AUDIT_LOG_GLOBAL_READ_ENABLED', 'UPLOAD_STORAGE_DRIVER', 'JWT_ACCESS_EXPIRES_IN', 'JWT_REFRESH_EXPIRES_IN', 'JWT_EXPIRES_IN',
  'BACKUP_ENGINE', 'BACKUP_SCHEDULE_ENABLED', 'BACKUP_SCHEDULE_CRON', 'BACKUP_SCHEDULE_HOUR', 'BACKUP_RETENTION_DAYS', 'PG_BIN_PATH', 'PORT', 'DO_SPACES_REGION'];
const COUNT_ONLY = ['STORAGE_LEGACY_PUBLIC_URLS', 'DO_SPACES_PUBLIC_URL', 'CORS_ORIGINS', 'FRONTEND_URL'];
const SECRETISH = /SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|ACCESS_KEY|PRIVATE|DATABASE_URL|DIRECT_URL|DSN/i;

const read = (dir, f) => { const p = join(dir, f); return existsSync(p) ? readFileSync(p, 'utf8') : null; };
const json = (s) => { if (s === null) return null; try { return JSON.parse(s); } catch { return { unparseable: true }; } };
const shaLike = (s) => (typeof s === 'string' && /^[0-9a-f]{7,40}$/i.test(s) ? s.toLowerCase() : null);

/** Reduce the app export to revision, instances and configuration facts. */
export function summarizeApp(appRaw) {
  const app = Array.isArray(appRaw) ? appRaw[0] : appRaw;
  if (!app || app.unparseable) return app ? { status: 'UNPARSEABLE' } : null;
  const spec = app.spec ?? {};
  const comps = [...(spec.services ?? []), ...(spec.workers ?? []), ...(spec.jobs ?? [])];
  const envs = [...(spec.envs ?? []), ...comps.flatMap((c) => c.envs ?? [])];
  const values = {}; const secrets = {}; const counted = {}; const otherNames = new Set(); const plaintextSecretLike = [];
  for (const e of envs) {
    const k = String(e.key ?? ''); if (!k) continue;
    const type = String(e.type ?? 'GENERAL').toUpperCase(); const v = e.value;
    const encrypted = typeof v === 'string' && v.startsWith('EV[');
    if (SECRET_NAMES.includes(k) || SECRETISH.test(k)) {
      secrets[k] = { present: v !== undefined && v !== '', type: type === 'SECRET' || encrypted ? 'SECRET' : 'GENERAL' };
      if (secrets[k].type !== 'SECRET' && secrets[k].present) plaintextSecretLike.push(k);
    } else if (VALUE_ALLOWLIST.includes(k)) {
      values[k] = encrypted ? '[encrypted]' : String(v ?? '').slice(0, 60);
    } else if (COUNT_ONLY.includes(k)) {
      counted[k] = { present: v !== undefined && v !== '', entries: encrypted ? null : String(v ?? '').split(',').filter((x) => x.trim()).length };
    } else otherNames.add(k);
  }
  const ad = app.active_deployment ?? null;
  const commits = [...new Set([...(ad?.services ?? []), ...(ad?.workers ?? []), ...(ad?.jobs ?? [])].map((s) => shaLike(s.source_commit_hash)).filter(Boolean))];
  const imageTags = comps.map((c) => c.image?.tag ?? c.image?.digest ?? null).filter(Boolean);
  // Frontend (static sites): build-time variables are shipped to every browser, so only names are kept and a
  // secret-looking name is flagged; no value is copied.
  const siteEnvNames = [...new Set((spec.static_sites ?? []).flatMap((c) => (c.envs ?? []).map((e) => String(e.key ?? ''))).filter(Boolean))].sort();
  const frontend = { staticSites: (spec.static_sites ?? []).length, envNames: siteEnvNames, secretLikeNames: siteEnvNames.filter((k) => SECRETISH.test(k)) };
  const instanceCount = comps.filter((c) => (spec.services ?? []).includes(c)).reduce((s, c) => s + Number(c.instance_count ?? 1), 0);
  return {
    components: comps.length, services: (spec.services ?? []).length,
    instanceCount: instanceCount || null,
    autoscaling: (spec.services ?? []).some((c) => c.autoscaling),
    activeDeployment: ad ? { commit: commits.length === 1 ? commits[0] : commits.length ? 'MULTIPLE' : (imageTags.map(shaLike).find(Boolean) ?? null), commits: commits.length, phase: ad.phase ?? null, createdAt: ad.created_at ?? null, cause: ad.cause ? String(ad.cause).slice(0, 40) : null } : null,
    region: app.region?.slug ?? spec.region ?? null,
    config: { values, secrets, countOnly: counted, otherNames: [...otherNames].sort(), plaintextSecretLike },
    frontend,
  };
}

export function summarizeDeployments(raw) {
  if (!raw || raw.unparseable) return raw ? { status: 'UNPARSEABLE' } : null;
  const list = Array.isArray(raw) ? raw : raw.deployments ?? [];
  const phases = {}; for (const d of list) phases[d.phase ?? 'UNKNOWN'] = (phases[d.phase ?? 'UNKNOWN'] ?? 0) + 1;
  const newest = list.map((d) => d.created_at).filter(Boolean).sort().pop() ?? null;
  return { count: list.length, phases, newestCreatedAt: newest };
}

export function summarizeDatabases(text) {
  if (text === null) return null;
  const rows = text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => l.split(/\s+/));
  // ID Name Engine Version NumNodes Region Status Size — ID and Name are dropped.
  return rows.map((r) => ({ engine: r[2] ?? null, version: r[3] ?? null, nodes: Number(r[4] ?? 0) || null, region: r[5] ?? null, status: r[6] ?? null, size: r[7] ?? null }));
}

export function summarizeBackups(raw, now = Date.now()) {
  if (!raw || raw.unparseable) return raw ? { status: 'UNPARSEABLE' } : null;
  const list = (Array.isArray(raw) ? raw : raw.backups ?? []).filter((b) => b.created_at);
  list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const n = list[0];
  return { count: list.length, oldest: list.length ? new Date(list[list.length - 1].created_at).toISOString() : null, newest: n ? { createdAt: new Date(n.created_at).toISOString(), ageHours: Math.round((now - new Date(n.created_at)) / 36e5), sizeGb: n.size_gigabytes ?? null } : null };
}

export function summarizeCdn(raw, bucket) {
  if (!raw || raw.unparseable) return raw ? { status: 'UNPARSEABLE' } : null;
  const list = Array.isArray(raw) ? raw : raw.endpoints ?? [];
  return { endpoints: list.map((e) => ({ originIsBucket: bucket ? String(e.origin ?? '').toLowerCase().startsWith(`${bucket.toLowerCase()}.`) : null, ttl: e.ttl ?? null, customDomain: !!e.custom_domain })) };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  for (const k of Object.keys(args)) if (/key|secret|token|pass/i.test(k)) throw new Refusal('CREDENTIAL_ARGUMENT_REFUSED', { argument: `--${k}` });
  const out = evidenceDir(args.out);
  const dir = join(out, 'raw', 'provider');
  if (!existsSync(dir)) throw new Refusal('PROVIDER_EXPORT_DIR_MISSING', { expected: '<out>/raw/provider/ (see PROVIDER-CHECKLIST.md)' });
  const files = ['app.json', 'deployments.json', 'databases.txt', 'db-backups.json', 'cdn.json'];
  const present = Object.fromEntries(files.map((f) => [f, existsSync(join(dir, f))]));
  const part = {
    kind: 'tempworks-phase7b-part', part: 'provider', toolkit: { name: TOOLKIT_NAME, version: TOOLKIT_VERSION, revision: toolkitRevision() },
    evidenceClass: args.environment === 'synthetic' ? 'SYNTHETIC_LOCAL' : 'OPERATIONAL_READ_ONLY',
    provider: args.provider ?? 'digitalocean', providerConfirmed: args['provider-confirmed'] === true || args['provider-confirmed'] === 'true',
    createdAt: new Date().toISOString(), exportsPresent: present,
    app: summarizeApp(json(read(dir, 'app.json'))),
    deployments: summarizeDeployments(json(read(dir, 'deployments.json'))),
    databases: summarizeDatabases(read(dir, 'databases.txt')),
    databaseBackups: summarizeBackups(json(read(dir, 'db-backups.json'))),
    cdn: summarizeCdn(json(read(dir, 'cdn.json')), args.bucket ?? null),
  };
  part.complete = files.every((f) => present[f]);
  writeJson(join(out, 'parts', 'provider.json'), part);
  process.stdout.write(`provider: ${part.complete ? 'COMPLETE' : 'INCOMPLETE'} — exports present: ${files.filter((f) => present[f]).join(', ') || 'none'}\n`);
  return part.complete ? 0 : 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => { process.exitCode = c; }).catch((e) => { process.stdout.write(`${e instanceof Refusal ? 'REFUSED' : 'ERROR'}: ${e.code ?? ''} ${JSON.stringify(e.detail ?? String(e.message ?? '').slice(0, 160))}\n`); process.exitCode = e instanceof Refusal ? 3 : 4; });
}
