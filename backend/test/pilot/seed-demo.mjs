// Only imported by --pilot, after starting the guarded disposable fixture.
// No changes to default permissions, migrations or application startup.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WORK_DIR, backendRequire } from '../security/lib/paths.mjs';
import { ids, login, api, multipart, payloadOf } from '../security/lib/http.mjs';
import { q, closeDb } from '../security/lib/db.mjs';
import { docTypes } from '../security/lib/phase2.mjs';

function expectId(response, action) {
  const id = payloadOf(response)?.id;
  assert.ok(response.status >= 200 && response.status < 300 && id, action + ' failed HTTP ' + response.status);
  return id;
}
async function pdf() {
  const PDF = backendRequire('pdfkit');
  const doc = new PDF();
  const parts = [];
  const done = new Promise((ok, fail) => {
    doc.on('data', b => parts.push(b)).once('end', () => ok(Buffer.concat(parts))).once('error', fail);
  });
  doc.fontSize(24).text('TempWorks Software2').moveDown().fontSize(15)
    .text('Local pilot / Tenant A').text('Fictional employee EA1').text('Preview sample only');
  doc.end();
  return done;
}
export async function seedDemo() {
  assert.ok(process.argv.includes('--pilot') && !process.env.SECFIX_BASE && process.env.SECFIX_PORT === '39125');
  try {
    const accounts = await q(`SELECT u.id, m."tenantId" FROM users u JOIN roles r ON r.id=u."roleId"
      LEFT JOIN tenant_memberships m ON m."userId"=u.id WHERE r.name='Finance'`);
    assert.deepEqual(accounts, [{id:ids.U_A_FINANCE, tenantId:ids.T_A}], 'unexpected Finance accounts');
    const granted = await q(`INSERT INTO role_permissions ("roleId","permissionId")
      SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
      WHERE r.name='Finance' AND p.name='finance:bulk-create' RETURNING "roleId"`);
    assert.equal(granted.length, 1);
    const jobs = {};
    for (const t of ['A','B']) {
      const row = await q(`INSERT INTO job_ads (id,title,slug,category,description,city,country,"updatedAt","tenantId")
        VALUES (gen_random_uuid()::text,$1,$2,'Pilot','Fictional vacancy','Demo','Testland',now(),$3) RETURNING id`,
        ['Pilot vacancy '+t, 'pilot-'+t.toLowerCase(), ids['T_'+t]]);
      jobs[t] = row[0].id;
    }
    const compliance = (await login('U_A_COMPLIANCE')).accessToken;
    const owner = { ownerType:'EMPLOYEE', ownerId:ids.E_A1 };
    const upload = multipart({ name:'Software2 Demo PDF', documentTypeId:ids.DOCTYPE_PASSPORT,
      entityType:'EMPLOYEE', entityId:owner.ownerId, issueDate:'2025-01-01', expiryDate:'2029-12-31' },
      {field:'file', name:'demo.pdf', type:'application/pdf', content:await pdf()});
    const preview = expectId(await api('POST','/documents/upload',{token:compliance,raw:upload.raw,headers:upload.headers}), 'sample PDF');
    const image = multipart({ name:'Software2 Sample', documentTypeId:ids.DOCTYPE_PASSPORT,
      entityType:'EMPLOYEE', entityId:owner.ownerId, issueDate:'2025-01-01', expiryDate:'2029-12-31' },
      {field:'file', name:'demo.png', type:'image/png', content:readFileSync(new URL('./demo.png', import.meta.url))});
    const picture = expectId(await api('POST','/documents/upload',{token:compliance,raw:image.raw,headers:image.headers}), 'sample image');
    const token = (await login('U_A_HR')).accessToken;
    const note = expectId(await api('POST','/profile-notes',{token, body:{...owner,text:'Check the sample file for EA1.'}}), 'note');
    const date = new Date(Date.now()+5*86400000).toISOString().slice(0,10);
    const reminder = expectId(await api('POST','/profile-notes/'+note+'/reminders',
      {token,body:{assigneeId:ids.U_A_HR,date,time:'12:00'}}), 'reminder');
    const procurement = expectId(await api('PUT','/document-procurements',
      {token, body:{...owner,documentTypeId:(await docTypes()).Y,status:'APPLIED'}}), 'procurement');
    writeFileSync(join(WORK_DIR,'server','pilot-sample.json'), JSON.stringify({jobs,picture,preview,reminder,procurement}), {mode:0o600});
  } finally { await closeDb(); }
}
