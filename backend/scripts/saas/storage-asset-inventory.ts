/**
 * Phase 1.1-C (REV-026 / SEC-16) — storage asset inventory.
 *
 * STRICTLY READ-ONLY. It never changes a database row, a stored object, an
 * object ACL or a bucket policy, and it has no repair mode. Converting
 * historical objects is a separate, reviewed operator procedure
 * (docs/software2-improvements/24-STORAGE-ASSET-INVENTORY-AND-MIGRATION-PLAN.md).
 *
 * What it reports, per stored file reference (every column that holds one):
 *   • locator format — CURRENT_BASE (DO_SPACES_PUBLIC_URL), LEGACY_BASE
 *     (STORAGE_LEGACY_PUBLIC_URLS), UPLOADS_PATH (/uploads/…), BARE_KEY,
 *     DATA_URI, EXTERNAL_URL (any other URL), INVALID (traversal, query,
 *     control characters), EMPTY;
 *   • asset class — confidential / personal-image / public-asset, from the
 *     storage key (classifyStorageKey: unknown keys are confidential);
 *   • expected access — private (confidential) or public-read;
 *   • local presence (local driver roots): PRESENT, MISSING, SYMLINK (never
 *     followed), NOT_LOCAL;
 *   • optionally, for remote objects in an ISOLATED, NON-PRODUCTION store:
 *     object existence and whether its ACL grants public read
 *     (--remote-check together with --confirm-non-production; credentials
 *     only from the dedicated INVENTORY_S3_* variables).
 * And across references:
 *   • MULTI_REFERENCED — one stored object referenced by several rows;
 *   • UNRECOGNIZED — locators outside every approved location;
 *   • CONFIDENTIAL_PUBLIC_LOCATION — confidential objects whose locator is
 *     a public bucket URL (they were uploaded public-read before Phase
 *     1.1-C, unless converted): the conversion work list.
 *
 * Output is JSON on stdout: counts per source and category; with --ids, the
 * row ids per category (never file names, keys, URLs or contents).
 *
 * Safety
 *   • Loopback databases only, unless --allow-remote is passed (TLS
 *     verified). Do NOT run it against production without the product
 *     owner's explicit authorisation: Phase 1.1-C ran it only against the
 *     synthetic security fixture.
 *   • All SQL runs in BEGIN TRANSACTION READ ONLY (default_transaction_read_only
 *     on) and is rolled back. Local checks use lstat only (no reads).
 *
 * Usage
 *   DATABASE_URL=postgres://…@127.0.0.1:…/db npx ts-node scripts/saas/storage-asset-inventory.ts \
 *     [--ids] [--local-root <dir> …] [--allow-remote] [--remote-check --confirm-non-production]
 */
/* eslint-disable no-console */
import { lstatSync } from 'fs';
import { resolve, join } from 'path';
import { classifyStorageKey, StorageAssetClass } from '../../src/common/storage/storage-asset-policy';

export type LocatorFormat =
  | 'CURRENT_BASE' | 'LEGACY_BASE' | 'UPLOADS_PATH' | 'BARE_KEY' | 'DATA_URI' | 'EXTERNAL_URL' | 'INVALID' | 'EMPTY';
export type LocalPresence = 'PRESENT' | 'MISSING' | 'SYMLINK' | 'NOT_LOCAL';

export interface LocatorInfo {
  format: LocatorFormat;
  /** Storage key (object key / path under the local root), when one can be derived safely. */
  key: string | null;
  assetClass: StorageAssetClass | null;
  remote: boolean;
}

export interface InventoryOptions {
  currentBase?: string;
  legacyBases?: string[];
  localRoots?: string[];
  withIds?: boolean;
  /** Optional remote probe (isolated, non-production store only). */
  remoteProbe?: (key: string) => Promise<{ exists: boolean; publicRead: boolean | null }>;
}

const trimBase = (b: string) => (b || '').trim().replace(/\/+$/, '');

function safeKey(rest: string): string | null {
  if (!rest || /[\0\\?#]/.test(rest) || /[\x00-\x1f]/.test(rest)) return null;
  const parts = rest.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  return parts.join('/');
}

/** Pure: classify one stored locator. */
export function classifyLocator(value: unknown, opts: Pick<InventoryOptions, 'currentBase' | 'legacyBases'> = {}): LocatorInfo {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) return { format: 'EMPTY', key: null, assetClass: null, remote: false };
  if (/^data:/i.test(v)) return { format: 'DATA_URI', key: null, assetClass: null, remote: false };
  const withKey = (format: LocatorFormat, rest: string, remote: boolean): LocatorInfo => {
    const key = safeKey(rest);
    return key ? { format, key, assetClass: classifyStorageKey(key), remote } : { format: 'INVALID', key: null, assetClass: null, remote };
  };
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) {
    const current = trimBase(opts.currentBase ?? '');
    if (current && v.startsWith(current + '/')) return withKey('CURRENT_BASE', v.slice(current.length + 1), true);
    for (const b of (opts.legacyBases ?? []).map(trimBase).filter(Boolean)) {
      if (v.startsWith(b + '/')) return withKey('LEGACY_BASE', v.slice(b.length + 1), true);
    }
    return { format: /^https?:\/\//i.test(v) ? 'EXTERNAL_URL' : 'INVALID', key: null, assetClass: null, remote: true };
  }
  if (v.startsWith('/uploads/')) return withKey('UPLOADS_PATH', v.slice('/uploads/'.length), false);
  if (v.startsWith('/')) return { format: 'INVALID', key: null, assetClass: null, remote: false };
  return withKey('BARE_KEY', v, false);
}

/** lstat only: never follows a symlink, never reads a byte. */
export function localPresence(info: LocatorInfo, roots: string[]): LocalPresence {
  if (!info.key || info.remote) return 'NOT_LOCAL';
  for (const root of roots) {
    try {
      const st = lstatSync(join(resolve(root), info.key));
      if (st.isSymbolicLink()) return 'SYMLINK';
      if (st.isFile()) return 'PRESENT';
    } catch { /* try next root */ }
  }
  return 'MISSING';
}

interface Source { name: string; sql: string; table: string; json?: 'draft-docs' | 'branding' }

/** Every column that stores a file locator (Phase 1.1-C inventory of storage consumers). */
export const SOURCES: Source[] = [
  { name: 'documents.fileUrl', table: 'documents', sql: `SELECT "id", "fileUrl" AS v FROM "documents"` },
  { name: 'financial_record_attachments.fileUrl', table: 'financial_record_attachments', sql: `SELECT "id", "fileUrl" AS v FROM "financial_record_attachments"` },
  { name: 'vehicle_documents.fileUrl', table: 'vehicle_documents', sql: `SELECT "id", "fileUrl" AS v FROM "vehicle_documents"` },
  { name: 'employee_work_history_attachments.fileUrl', table: 'employee_work_history_attachments', sql: `SELECT "id", "fileUrl" AS v FROM "employee_work_history_attachments"` },
  { name: 'profile_note_attachments.fileUrl', table: 'profile_note_attachments', sql: `SELECT "id", "fileUrl" AS v FROM "profile_note_attachments"` },
  { name: 'users.photoUrl', table: 'users', sql: `SELECT "id", "photoUrl" AS v FROM "users" WHERE "photoUrl" IS NOT NULL` },
  { name: 'employees.photoUrl', table: 'employees', sql: `SELECT "id", "photoUrl" AS v FROM "employees" WHERE "photoUrl" IS NOT NULL` },
  { name: 'applicants.photoUrl', table: 'applicants', sql: `SELECT "id", "photoUrl" AS v FROM "applicants" WHERE "photoUrl" IS NOT NULL` },
  { name: 'application_drafts.photoUrl', table: 'application_drafts', sql: `SELECT "id", "photoUrl" AS v FROM "application_drafts" WHERE "photoUrl" IS NOT NULL` },
  { name: 'application_drafts.documents[].url', table: 'application_drafts', json: 'draft-docs', sql: `SELECT "id", "documents" AS v FROM "application_drafts"` },
  { name: 'agencies.logoUrl', table: 'agencies', sql: `SELECT "id", "logoUrl" AS v FROM "agencies" WHERE "logoUrl" IS NOT NULL` },
  { name: 'company_export_profiles.logoUrl', table: 'company_export_profiles', sql: `SELECT "id", "logoUrl" AS v FROM "company_export_profiles" WHERE "logoUrl" IS NOT NULL` },
  { name: 'tenants.branding.logoUrl', table: 'tenants', json: 'branding', sql: `SELECT "id", "branding" AS v FROM "tenants" WHERE "branding" IS NOT NULL` },
  { name: 'system_settings.branding.*Url', table: 'system_settings', sql: `SELECT "id", "value" AS v FROM "system_settings" WHERE "key" LIKE 'branding.%' AND "key" ILIKE '%url'` },
];

function expand(source: Source, row: { id: string; v: unknown }): Array<{ ref: string; value: unknown }> {
  if (source.json === 'draft-docs') {
    const docs = Array.isArray(row.v) ? row.v : [];
    return docs.map((d: any, i: number) => ({ ref: `${row.id}#${i}`, value: d?.url ?? d?.fileUrl }));
  }
  if (source.json === 'branding') {
    const b = row.v && typeof row.v === 'object' ? (row.v as Record<string, unknown>) : {};
    return Object.entries(b).filter(([k, x]) => /url$/i.test(k) && typeof x === 'string' && x).map(([k, x]) => ({ ref: `${row.id}#${k}`, value: x }));
  }
  return [{ ref: row.id, value: row.v }];
}

type Bucket = { count: number; ids?: string[] };
const bump = (m: Record<string, Bucket>, k: string, ref: string, withIds: boolean) => {
  const b = (m[k] ??= { count: 0, ...(withIds ? { ids: [] } : {}) });
  b.count++;
  if (withIds) b.ids!.push(ref);
};

export interface InventoryReport {
  report: 'storage-asset-inventory';
  readOnly: true;
  generatedAt: string;
  sources: Record<string, {
    rows: number; references: number; skipped?: string;
    byFormat: Record<string, Bucket>; byClass: Record<string, Bucket>; local: Record<string, Bucket>; remote?: Record<string, Bucket>;
  }>;
  findings: Record<'MISSING_LOCAL' | 'SYMLINK_LOCAL' | 'UNRECOGNIZED' | 'CONFIDENTIAL_PUBLIC_LOCATION' | 'MULTI_REFERENCED' | 'REMOTE_MISSING' | 'REMOTE_PUBLIC_CONFIDENTIAL', Bucket>;
  remoteCheck: 'not-run' | 'run';
}

interface Queryable { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> }

/** Run the inventory with an already-open client inside a READ ONLY transaction. */
export async function runInventory(client: Queryable, opts: InventoryOptions = {}): Promise<InventoryReport> {
  const withIds = !!opts.withIds;
  const roots = opts.localRoots ?? [];
  const findings: InventoryReport['findings'] = {
    MISSING_LOCAL: { count: 0 }, SYMLINK_LOCAL: { count: 0 }, UNRECOGNIZED: { count: 0 }, CONFIDENTIAL_PUBLIC_LOCATION: { count: 0 },
    MULTI_REFERENCED: { count: 0 }, REMOTE_MISSING: { count: 0 }, REMOTE_PUBLIC_CONFIDENTIAL: { count: 0 },
  };
  if (withIds) for (const f of Object.values(findings)) f.ids = [];
  const add = (k: keyof typeof findings, ref: string) => { findings[k].count++; if (withIds) findings[k].ids!.push(ref); };
  const byObject = new Map<string, string[]>();
  const sources: InventoryReport['sources'] = {};

  for (const source of SOURCES) {
    const exists = (await client.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`public."${source.table}"`])).rows[0]?.ok === true;
    const entry = { rows: 0, references: 0, byFormat: {}, byClass: {}, local: {} } as InventoryReport['sources'][string];
    sources[source.name] = entry;
    if (!exists) { entry.skipped = 'table absent'; continue; }
    const { rows } = await client.query(source.sql);
    entry.rows = rows.length;
    for (const row of rows) {
      for (const { ref, value } of expand(source, row)) {
        const r = `${source.name}:${ref}`;
        entry.references++;
        const info = classifyLocator(value, opts);
        bump(entry.byFormat, info.format, r, withIds);
        bump(entry.byClass, info.assetClass ?? 'n/a', r, withIds);
        const presence = localPresence(info, roots);
        bump(entry.local, presence, r, withIds);
        if (presence === 'MISSING') add('MISSING_LOCAL', r);
        if (presence === 'SYMLINK') add('SYMLINK_LOCAL', r);
        if (info.format === 'INVALID' || info.format === 'EXTERNAL_URL') add('UNRECOGNIZED', r);
        if (info.remote && info.key && info.assetClass === 'confidential') add('CONFIDENTIAL_PUBLIC_LOCATION', r);
        if (info.key) {
          const obj = `${info.remote ? 'remote' : 'local'}:${info.key}`;
          byObject.set(obj, [...(byObject.get(obj) ?? []), r]);
        }
        if (opts.remoteProbe && info.remote && info.key) {
          const res = await opts.remoteProbe(info.key);
          entry.remote ??= {};
          bump(entry.remote, !res.exists ? 'MISSING' : res.publicRead === true ? 'PUBLIC_READ' : res.publicRead === false ? 'PRIVATE' : 'ACL_UNKNOWN', r, withIds);
          if (!res.exists) add('REMOTE_MISSING', r);
          else if (res.publicRead === true && info.assetClass === 'confidential') add('REMOTE_PUBLIC_CONFIDENTIAL', r);
        }
      }
    }
  }
  for (const refs of byObject.values()) {
    if (refs.length > 1) { findings.MULTI_REFERENCED.count++; if (withIds) findings.MULTI_REFERENCED.ids!.push(refs.join(',')); }
  }
  return {
    report: 'storage-asset-inventory', readOnly: true, generatedAt: new Date().toISOString(),
    sources, findings, remoteCheck: opts.remoteProbe ? 'run' : 'not-run',
  };
}

export function isLoopbackUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, '');
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  } catch {
    return false;
  }
}

/** Remote probe: HeadObject + GetObjectAcl only (no reads, no writes). */
async function s3Probe(): Promise<(key: string) => Promise<{ exists: boolean; publicRead: boolean | null }>> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const s3 = require('@aws-sdk/client-s3');
  // Dedicated variables, never the application's DO_SPACES_* settings, so
  // the probe cannot pick up production credentials from an .env by accident.
  const e = process.env;
  const endpoint = e.INVENTORY_S3_ENDPOINT, bucket = e.INVENTORY_S3_BUCKET;
  if (!endpoint || !bucket || !e.INVENTORY_S3_ACCESS_KEY || !e.INVENTORY_S3_SECRET_KEY) {
    throw new Error('--remote-check needs the isolated store settings INVENTORY_S3_ENDPOINT, _BUCKET, _ACCESS_KEY, _SECRET_KEY');
  }
  const client = new s3.S3Client({
    endpoint, region: e.INVENTORY_S3_REGION || 'us-east-1', forcePathStyle: e.INVENTORY_S3_FORCE_PATH_STYLE === 'true',
    credentials: { accessKeyId: e.INVENTORY_S3_ACCESS_KEY, secretAccessKey: e.INVENTORY_S3_SECRET_KEY },
  });
  const ALL_USERS = 'http://acs.amazonaws.com/groups/global/AllUsers';
  return async (key: string) => {
    try {
      await client.send(new s3.HeadObjectCommand({ Bucket: bucket, Key: key }));
    } catch (err: any) {
      if (err?.$metadata?.httpStatusCode === 404 || err?.name === 'NotFound') return { exists: false, publicRead: null };
      throw err;
    }
    try {
      const acl = await client.send(new s3.GetObjectAclCommand({ Bucket: bucket, Key: key }));
      const pub = (acl.Grants ?? []).some((g: any) => g?.Grantee?.URI === ALL_USERS && /READ|FULL_CONTROL/.test(g?.Permission ?? ''));
      return { exists: true, publicRead: pub };
    } catch {
      return { exists: true, publicRead: null };
    }
  };
}

function argValues(flag: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => { if (a === flag && process.argv[i + 1]) out.push(process.argv[i + 1]); });
  return out;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const allowRemote = process.argv.includes('--allow-remote');
  const local = isLoopbackUrl(url);
  if (!local && !allowRemote) {
    throw new Error('Refusing a non-loopback database without --allow-remote (read-only inventory; production needs explicit product-owner authorisation).');
  }
  let remoteProbe: InventoryOptions['remoteProbe'];
  if (process.argv.includes('--remote-check')) {
    if (!process.argv.includes('--confirm-non-production')) {
      throw new Error('--remote-check probes object ACLs; it runs only against an isolated, non-production store and needs --confirm-non-production.');
    }
    remoteProbe = await s3Probe();
  }
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Client } = require('pg');
  const client = new Client({ connectionString: url, ssl: local ? false : { rejectUnauthorized: true } });
  await client.connect();
  try {
    await client.query('SET default_transaction_read_only = on');
    await client.query('BEGIN TRANSACTION READ ONLY');
    const roots = argValues('--local-root');
    const report = await runInventory(client, {
      currentBase: process.env.DO_SPACES_PUBLIC_URL,
      legacyBases: (process.env.STORAGE_LEGACY_PUBLIC_URLS || '').split(','),
      localRoots: roots.length ? roots : [resolve(process.cwd(), 'uploads'), ...(process.env.UPLOAD_DEST ? [process.env.UPLOAD_DEST] : [])],
      withIds: process.argv.includes('--ids'),
      remoteProbe,
    });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(`storage-asset-inventory: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
