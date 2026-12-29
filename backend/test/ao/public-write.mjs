import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function publicWrites(c, http, live) {
  const storage = live.app.get(require('../../dist/src/common/storage/storage.service').StorageService);
  const previous = storage.uploadFile,
    network = globalThis.fetch,
    uploaded = [];
  const env = {
    RECAPTCHA_SECRET_KEY: 'test-only',
    FRONTEND_URL: 'https://careers.example.invalid',
    AO1_PUBLIC_TENANT_SLUG: 'test-a',
  };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  try {
    assert.equal(new URL(live.origin).hostname, '127.0.0.1');
    Object.assign(process.env, env);
    globalThis.fetch = async (url, opts) => {
      if (url === 'https://www.google.com/recaptcha/api/siteverify')
        return Response.json({
          hostname: 'careers.example.invalid',
          success: opts.body.get('response') === 'test-yes',
        });
      assert.equal(new URL(url).origin, live.origin);
      return network(url, opts);
    };
    storage.uploadFile = async (bytes, options) => {
      uploaded.push(options.keyPrefix);
      return { url: options.keyPrefix + '/synthetic.bin' };
    };
    await c.query(`INSERT INTO job_ads(id,title,slug,category,description,city,country,status,"tenantId","updatedAt") VALUES
  ('job-a','Test','lab-published','A','Lab','Demo','XX','PUBLISHED','A',now()),('job-b','Closed','lab-closed','B','Lab','Demo','XX','DRAFT','B',now())`);
    const post = (fields, status) =>
      http(null, 'POST', '/applicants/public/submit', status, {
        firstName: 'Demo',
        lastName: 'Person',
        phone: '+12025550123',
        email: 'lead@example.invalid',
        recaptchaToken: 'test-yes',
        jobAdId: 'job-a',
        ...fields,
      });
    await post({ recaptchaToken: 'wrong' }, 400);
    await post({ tenantId: 'B' }, 400);
    await post({ jobAdId: 'job-b' }, 404);
    const lead = await post({}, 201);
    assert.ok(lead.uploadToken && lead.id && !lead.email);
    const general = await post({ jobAdId: undefined, email: 'general@example.invalid' }, 201);
    assert.equal(
      (
        await c.query(
          'SELECT count(*)::int n FROM applicants WHERE id=ANY($1::text[]) AND "tenantId"=$2 AND tier=$3 AND status=$4',
          [[lead.id, general.id], 'A', 'LEAD', 'NEW'],
        )
      ).rows[0].n,
      2,
    );
    const attachment = async (id, token, status, bytes = '%PDF-1.7 test') => {
      const form = new FormData();
      for (const [k, v] of Object.entries({
        entityId: id,
        uploadToken: token,
        name: 'demo',
        documentTypeName: 'Termination test',
      }))
        form.set(k, v);
      form.set('file', new Blob([bytes], { type: 'application/pdf' }), 'demo.pdf');
      const response = await fetch(live.origin + '/api/v1/documents/public/upload', {
        method: 'POST',
        body: form,
      });
      assert.equal(response.status, status, 'public upload ' + response.status);
      return response.json();
    };
    await attachment(general.id, lead.uploadToken, 403);
    await attachment(lead.id, lead.uploadToken, 400, 'invalid');
    assert.equal(uploaded.length, 0);
    const doc = await attachment(lead.id, lead.uploadToken, 201);
    assert.equal(uploaded.length, 1);
    assert.ok(doc.docId && !doc.fileUrl);
    assert.equal(
      (await c.query('SELECT "tenantId" FROM documents WHERE id=$1 AND "entityId"=$2', [doc.id, lead.id]))
        .rows[0].tenantId,
      'A',
    );
    await c.query("UPDATE applicants SET status='SCREENING' WHERE id=$1", [lead.id]);
    await attachment(lead.id, lead.uploadToken, 404);
    assert.equal(uploaded.length, 1);
    return {
      submission: true,
      serverDestination: true,
      publicUpload: true,
      wrongOwnerRejected: true,
      contentRejected: true,
      closedLeadRejected: true,
    };
  } finally {
    storage.uploadFile = previous;
    globalThis.fetch = network;
    for (const [key, value] of Object.entries(before))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
}
