#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// acl-s3-sim.mjs — Phase 7A (RR-01): a LOCAL, ACL-ENFORCING S3-compatible
// object store for the secure backup / restore drill.
//
// Why: the earlier simulators (s3rver, moto) accept an ACL on PutObject but do
// not enforce it on anonymous requests, so they cannot show that a restored
// confidential object is NOT publicly readable. This simulator does:
//
//   * an anonymous request (no Authorization header, no presigned query) may
//     only GET / HEAD an object whose stored ACL is `public-read`; everything
//     else (private object, listing, PUT, DELETE, ?acl) is 403 AccessDenied;
//   * an authenticated request must carry the configured access key in its
//     SigV4 `Credential=` (a wrong key is 403 InvalidAccessKeyId). The
//     signature itself is NOT verified — this is a local test double, not a
//     security boundary; it identifies the caller, it does not authenticate it;
//   * the object ACL is taken from `x-amz-acl` (absent → private, as on AWS
//     and Spaces), and GetObjectAcl returns the matching grant list (an
//     AllUsers READ grant only for public-read);
//   * content type, content disposition and x-amz-meta-* are stored and
//     returned.
//
// Scope: path-style requests only; ListObjectsV2 (single page); PutObject,
// GetObject, HeadObject, DeleteObject, GetObjectAcl, PutObjectAcl,
// CreateBucket. Multipart uploads are answered 501 (not needed by the drill).
// Data lives in memory: nothing is written to disk.
//
// Listens on 127.0.0.1 only. Never use it for anything but local drills.
//
//   SIM_PORT          port (0 = random; the chosen port is printed as JSON)
//   SIM_ACCESS_KEY    the only accepted access key
//   SIM_BUCKETS       comma-separated buckets to create at start
//   SIM_FAIL_PUT_RE   optional regex: PutObject of a matching key answers 500
//                     (fault injection for the "restore failure" check)
// ─────────────────────────────────────────────────────────────────────────────
import http from 'node:http';
import { createHash } from 'node:crypto';

const ACCESS_KEY = process.env.SIM_ACCESS_KEY || '';
if (!ACCESS_KEY) { console.error('[acl-s3-sim] SIM_ACCESS_KEY is required'); process.exit(2); }
const FAIL_PUT_RE = process.env.SIM_FAIL_PUT_RE ? new RegExp(process.env.SIM_FAIL_PUT_RE) : null;
const buckets = new Map(); // name -> Map(key -> object)
for (const b of (process.env.SIM_BUCKETS || '').split(',').map((s) => s.trim()).filter(Boolean)) buckets.set(b, new Map());
const audit = []; // { method, bucket, key, anonymous, status }

const ALL_USERS = 'http://acs.amazonaws.com/groups/global/AllUsers';
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function reply(res, status, body = '', headers = {}) {
  res.writeHead(status, { 'content-type': 'application/xml', ...headers });
  res.end(body);
}
function s3Error(res, status, code, message) {
  reply(res, status, `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${xmlEsc(message)}</Message></Error>`);
}

// aws-chunked bodies (streaming SigV4 / trailing checksums): strip the framing.
function decodeAwsChunked(buf) {
  const out = []; let i = 0;
  while (i < buf.length) {
    const eol = buf.indexOf('\r\n', i);
    if (eol < 0) break;
    const size = parseInt(buf.slice(i, eol).toString('latin1').split(';')[0], 16);
    if (!Number.isFinite(size)) break;
    if (size === 0) break;
    out.push(buf.slice(eol + 2, eol + 2 + size));
    i = eol + 2 + size + 2;
  }
  return Buffer.concat(out);
}

function identify(req, url) {
  const auth = req.headers.authorization || '';
  const presigned = url.searchParams.get('X-Amz-Credential');
  if (!auth && !presigned) return { anonymous: true };
  const cred = presigned || (auth.match(/Credential=([^,\s]+)/) || [])[1] || '';
  const key = decodeURIComponent(cred).split('/')[0];
  return { anonymous: false, validKey: key === ACCESS_KEY };
}

function aclXml(obj) {
  const owner = '<Owner><ID>sim-owner</ID><DisplayName>sim-owner</DisplayName></Owner>';
  const ownerGrant = '<Grant><Grantee xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="CanonicalUser"><ID>sim-owner</ID><DisplayName>sim-owner</DisplayName></Grantee><Permission>FULL_CONTROL</Permission></Grant>';
  const pub = obj.acl === 'public-read'
    ? `<Grant><Grantee xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="Group"><URI>${ALL_USERS}</URI></Grantee><Permission>READ</Permission></Grant>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?><AccessControlPolicy>${owner}<AccessControlList>${ownerGrant}${pub}</AccessControlList></AccessControlPolicy>`;
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let status = 500;
    const url = new URL(req.url, 'http://sim');
    const parts = url.pathname.split('/').filter((_, i) => i > 0);
    const bucketName = decodeURIComponent(parts[0] || '');
    const key = parts.slice(1).map(decodeURIComponent).join('/');
    const who = identify(req, url);
    const done = (s) => { status = s; audit.push({ method: req.method, bucket: bucketName, key, anonymous: who.anonymous, status }); };
    try {
      // Control endpoint (loopback only): the drill reads the request audit.
      if (url.pathname === '/__sim/audit' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(audit)); return;
      }
      if (!who.anonymous && !who.validKey) { s3Error(res, 403, 'InvalidAccessKeyId', 'unknown access key'); return done(403); }
      if (!bucketName) { s3Error(res, 403, 'AccessDenied', 'ListBuckets is not supported'); return done(403); }
      if (req.method === 'PUT' && !key) {
        if (who.anonymous) { s3Error(res, 403, 'AccessDenied', 'anonymous'); return done(403); }
        if (!buckets.has(bucketName)) buckets.set(bucketName, new Map());
        reply(res, 200); return done(200);
      }
      const bucket = buckets.get(bucketName);
      if (!bucket) { s3Error(res, 404, 'NoSuchBucket', bucketName); return done(404); }
      if (!key) {
        if (req.method !== 'GET') { s3Error(res, 405, 'MethodNotAllowed', req.method); return done(405); }
        if (who.anonymous) { s3Error(res, 403, 'AccessDenied', 'anonymous listing'); return done(403); }
        const prefix = url.searchParams.get('prefix') || '';
        const items = [...bucket.entries()].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1));
        const contents = items.map(([k, o]) => `<Contents><Key>${xmlEsc(k)}</Key><Size>${o.body.length}</Size><ETag>"${o.etag}"</ETag><LastModified>${o.at}</LastModified><StorageClass>STANDARD</StorageClass></Contents>`).join('');
        reply(res, 200, `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${xmlEsc(bucketName)}</Name><Prefix>${xmlEsc(prefix)}</Prefix><KeyCount>${items.length}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`);
        return done(200);
      }
      if (url.searchParams.has('uploads') || url.searchParams.has('uploadId')) { s3Error(res, 501, 'NotImplemented', 'multipart uploads are not simulated'); return done(501); }
      const obj = bucket.get(key);
      if (url.searchParams.has('acl')) {
        if (who.anonymous) { s3Error(res, 403, 'AccessDenied', 'anonymous'); return done(403); }
        if (!obj) { s3Error(res, 404, 'NoSuchKey', key); return done(404); }
        if (req.method === 'GET') { reply(res, 200, aclXml(obj)); return done(200); }
        if (req.method === 'PUT') { obj.acl = req.headers['x-amz-acl'] === 'public-read' ? 'public-read' : 'private'; reply(res, 200); return done(200); }
        s3Error(res, 405, 'MethodNotAllowed', req.method); return done(405);
      }
      if (req.method === 'PUT') {
        if (who.anonymous) { s3Error(res, 403, 'AccessDenied', 'anonymous write'); return done(403); }
        if (req.headers['x-amz-copy-source']) { s3Error(res, 501, 'NotImplemented', 'CopyObject is not simulated'); return done(501); }
        if (FAIL_PUT_RE && FAIL_PUT_RE.test(key)) { s3Error(res, 500, 'InternalError', 'injected failure'); return done(500); }
        let body = Buffer.concat(chunks);
        if (/aws-chunked/.test(req.headers['content-encoding'] || '') || req.headers['x-amz-decoded-content-length']) body = decodeAwsChunked(body);
        const acl = req.headers['x-amz-acl'] || 'private';
        if (!['private', 'public-read'].includes(acl)) { s3Error(res, 400, 'InvalidArgument', `unsupported ACL ${acl}`); return done(400); }
        const meta = {};
        for (const [h, v] of Object.entries(req.headers)) if (h.startsWith('x-amz-meta-')) meta[h] = v;
        const etag = createHash('md5').update(body).digest('hex');
        bucket.set(key, {
          body, acl, etag, meta, at: new Date().toISOString(),
          contentType: req.headers['content-type'] || 'application/octet-stream',
          contentDisposition: req.headers['content-disposition'] || '',
        });
        reply(res, 200, '', { etag: `"${etag}"` }); return done(200);
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (!obj) { if (who.anonymous) { s3Error(res, 403, 'AccessDenied', 'anonymous'); return done(403); } s3Error(res, 404, 'NoSuchKey', key); return done(404); }
        if (who.anonymous && obj.acl !== 'public-read') { s3Error(res, 403, 'AccessDenied', 'object is private'); return done(403); }
        const headers = { 'content-type': obj.contentType, 'content-length': String(obj.body.length), etag: `"${obj.etag}"`, 'last-modified': new Date(obj.at).toUTCString(), ...obj.meta };
        if (obj.contentDisposition) headers['content-disposition'] = obj.contentDisposition;
        res.writeHead(200, headers);
        res.end(req.method === 'HEAD' ? undefined : obj.body);
        return done(200);
      }
      if (req.method === 'DELETE') {
        if (who.anonymous) { s3Error(res, 403, 'AccessDenied', 'anonymous delete'); return done(403); }
        bucket.delete(key); reply(res, 204); return done(204);
      }
      s3Error(res, 405, 'MethodNotAllowed', req.method); return done(405);
    } catch (e) {
      s3Error(res, 500, 'InternalError', e.message); return done(500);
    }
  });
});

server.listen(Number(process.env.SIM_PORT || 0), '127.0.0.1', () => {
  process.stdout.write(JSON.stringify({ ready: true, port: server.address().port }) + '\n');
});
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => server.close(() => process.exit(0)));
