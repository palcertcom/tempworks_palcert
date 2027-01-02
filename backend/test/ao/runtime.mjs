import { checkOrderProof } from './ordered-layout.mjs';
import { fixtureReader } from './service-context.mjs';
import { writeMatrix } from './write-matrix.mjs';
import { verifyR2Writes } from './write-http.mjs';
import { withR2Client } from './r2-client.mjs';
import { runR2 } from './r2.mjs';
import { customerBrowser } from './customer-browser.mjs';
import { customer } from './customer.mjs';
import { installExtensions } from './extensions.mjs';
import { edgeActions } from './dependants.mjs';
import { fill, unchanged } from './rollback-fixture.mjs';
import { roles } from './roles.mjs';
import { browserChecks } from './browser.mjs';
import { stageTests } from './workflow.mjs';
import { payroll, race } from './payroll.mjs';
import { buildCrb } from './build-crb.mjs';
import { recovery } from './recovery.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { testReferences } from './references.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { catalog, digest, fingerprint, layout } from './identity.mjs';
const require = createRequire(import.meta.url);
require('../security/lib/egress-guard.cjs');
const { Client } = require('pg');
const { applicationClient } = require('../../dist/src/ao/client');

const { JwtService } = require('@nestjs/jwt');
const { loadAuthConfig } = require('../../dist/src/auth/auth-config');
const { SessionTokensService } = require('../../dist/src/auth/session-tokens.service');
const { JwtStrategy } = require('../../dist/src/auth/strategies/jwt.strategy');
const { AoAdmission } = require('../../dist/src/ao/admission');
const { AoSideTables } = require('../../dist/src/ao/side-tables');
const { AoNotes } = require('../../dist/src/ao/notes');
const { verify } = require('jsonwebtoken');

const secret = () => randomBytes(32).toString('hex');
async function fixture(c, config) {
  const sessions = new SessionTokensService(new JwtService(), config);
  const tokens = {};
  const people = {
    agent: ['Agency User', 'A'],
    remote: ['Agency User', 'A'],
    alice: ['HR Manager', 'A'],
    bob: ['HR Manager', 'A'],
    exitUser: ['HR Manager', 'A'],
    admin: ['System Admin', 'A'],
    reader: ['Read Only', 'A'],
    other: ['HR Manager', 'B'],
  };
  const ids = { A: randomUUID(), B: randomUUID(), contract: randomUUID() };
  const perms = [
    'users:update','roles:create','roles:update','roles:delete','users:delete','tenants:manage-members','users:create', 'compliance:update',
    'job-ads:create',
    'job-ads:update',
    'job-ads:delete',
    'settings:create',
    'settings:delete',
    'company-profiles:create',
    'company-profiles:update',
    'company-profiles:delete',
    'employees:delete', 'employees:manage-agency-access',
    'employees:create',
    'employees:read',
    'employees:update',
    'applicants:create','applicants:delete','applicants:approve','applicants:convert',
    'applicants:bulk-action',
    'applicants:read',
    'applicants:update',
    'documents:revert-verification',
    'documents:create',
    'documents:read',
    'attendance:create', 'attendance:lock', 'logs:read', 'logs:delete',
    'attendance:update',
    'workflow:create',
    'workflow:delete',
    'workflow:update',
    'documents:update',
    'settings:update',
    'finance:bulk-create',
    'finance:create', 'finance:update', 'finance:delete', 'finance:status',
    'finance:read',
    'settings:read',
    'agencies:create', 'agencies:delete','agencies:manage-permissions',
    'agencies:read',
    'agencies:update',
    'workflow:read',
    'attendance:delete',
    'reports:read', 'reports:export', 'reports:create', 'reports:delete',
    'vehicles:create',
    'vehicles:update',
    'vehicles:delete',
    'vehicles:read',
  ];
  for (const tenant of ['A', 'B']) {
    await c.query('INSERT INTO tenants(id,slug,name) VALUES($1,$2,$2)', [
      tenant,
      'test-' + tenant.toLowerCase(),
    ]);
    await c.query(
      `INSERT INTO agencies(id,name,country,"contactPerson",email,phone,"updatedAt","tenantId") VALUES ($1,$1,'XX','test',$2,'000',now(),$3)`,
      ['ag' + tenant, tenant + '@example.invalid', tenant],
    );
    await c.query(
      `INSERT INTO employees(id,"firstName","lastName",email,phone,nationality,"dateOfBirth","addressLine1",city,country,"postalCode","updatedAt","agencyId","tenantId")
    VALUES ($1,'Test','Employee',$2,'000','XX','1990-01-01','test','test','XX','000',now(),$3,$4)`,
      [ids[tenant], 'e' + tenant + '@example.invalid', 'ag' + tenant, tenant],
    );
  }
  await c.query(
    `INSERT INTO agencies(id,name,country,"contactPerson",email,phone,"updatedAt","tenantId") VALUES ('agC','agC','XX','test','agC@example.invalid','000',now(),'A')`,
  );
  for (const p of perms) {
    await c.query(
      'INSERT INTO permissions(id,name,module,action) VALUES($1,$1,$2,$3) ON CONFLICT (name) DO NOTHING',
      [p, ...p.split(':')],
    );
  }
  for (const role of new Set(Object.values(people).map((r) => r[0]))) {
    await c.query('INSERT INTO roles(id,name,"updatedAt") VALUES ($1,$1,now())', [role]);
    for (const p of perms.filter(
      (p) => !['Read Only', 'Agency User'].includes(role) || p.endsWith(':read'),
    )) {
      await c.query(
        'INSERT INTO role_permissions("roleId","permissionId") SELECT $1,id FROM permissions WHERE name=$2',
        [role, p],
      );
    }
  }
  for (const [userId, [role, tenantId]] of Object.entries(people)) {
    const email = userId + '@example.invalid',
      membershipId = 'm-' + userId;
    const session = await sessions.issue({ userId, email, role, tenantId, membershipId });
    await c.query(
      `INSERT INTO users(id,email,"passwordHash","firstName","lastName","roleId","agencyId","updatedAt","refreshToken")
     VALUES($1,$2,'locked','Test','Account',$3,$4,now(),$5)`,
      [userId, email, role, userId === 'remote' ? 'agC' : 'ag' + tenantId, session.storedCredential],
    );
    await c.query('INSERT INTO tenant_memberships(id,"userId","tenantId") VALUES($1,$2,$3)', [
      membershipId,
      userId,
      tenantId,
    ]);
    tokens[userId] = session.accessToken;
  }
  await c.query(
    `INSERT INTO vehicles(id,"registrationNumber",make,model,"tenantId","agencyId") VALUES ('car','TEST-001','test','test','A','agA'),('foreign','TEST-002','test','test','B','agB')`,
  );
  await c.query(
    `INSERT INTO document_types(id,name,category,"updatedAt") VALUES('term','Termination test','test',now())`,
  );
  await c.query(
    `INSERT INTO documents(id,name,"documentTypeId","entityType","entityId","fileUrl","mimeType","fileSize","uploadedById","updatedAt","tenantId")
 VALUES ('doc','T','term','EMPLOYEE',$1,'test','text/plain',1,'alice',now(),'A'),('bad','T','term','EMPLOYEE',$2,'test','text/plain',1,'other',now(),'B')`,
    [ids.A, ids.B],
  );
  await c.query(
    `INSERT INTO employment_contracts(id,"employeeId","tenantId","startDate") VALUES ($1,$2,'A',now())`,
    [ids.contract, ids.A],
  );
  // Pre-existing synthetic lock examples, never enable extension lock creation.
  await c.query(
    `INSERT INTO attendance_locked_periods(id,year,month,"tenantId") VALUES ('old-lock',2028,2,'A')`,
  );
  await c.query(
    `INSERT INTO attendance_period_locks(id,scope,"tenantId","employeeId",year,month,"lockedAt","createdAt")
 VALUES ('extension','EMPLOYEE','A',$1,2028,3,now(),now())`,
    [ids.A],
  );
  return { tokens, ids };
}

export async function exercise(cluster, major, exceptions, NativeClient, nativeDir) {
  return withR2Client((ReadClient, models, info, dir) =>
    execute(cluster, major, exceptions, NativeClient, { ReadClient, models, info, dir, nativeDir }),
  );
}

async function execute(cluster, major, exceptions, NativeClient, readerSpec) {
  const db = 'ao_lab_' + major;
  const secrets = {
    JWT_SECRET: secret(),
    JWT_REFRESH_SECRET: secret(),
    JWT_REFRESH_DIGEST_SECRET: secret(),
    FINANCE_PREVIEW_SECRET: secret(),
  };
  Object.assign(process.env, secrets);
  const conf = loadAuthConfig(secrets);
  const results = { http: [], checks: [] };
  const client = async (name, dbName = db) => {
    const c = new Client({ connectionString: cluster.url(dbName), application_name: name });
    await c.connect();
    return c;
  };
  const backup = join(cluster.root, 'initial.dump');
  const tool = (name, ...args) =>
    execFileSync(join(cluster.BIN, name), args, { env: cluster.env(), stdio: 'pipe' });
  tool('pg_dump', '-Fc', '-f', backup, 'tier_s');
  cluster.psql('postgres', 'CREATE DATABASE ' + db);
  tool('pg_restore', '--exit-on-error', '-d', db, backup);
  const c = await client('tw:one:pool');
  let live;
  const dir = mkdtempSync(join(process.cwd(), '.ao-recovery-'));
  const build = await buildCrb(dir);
  let manifestHash;
  const version = 'ao1-lab-' + major;
  async function control(epoch, kind) {
    await c.query(
      `INSERT INTO release_compatibility_epochs VALUES($1,'AO1-S',$2,$3,$4,clock_timestamp(),'synthetic')`,
      [epoch, [kind === 'CRB' ? build.entry : version + '-' + kind], [kind], manifestHash],
    );
    await c.query("SELECT set_config('application_name',$1,false)", ['tw:' + epoch + ':pool']);
  }
  async function writes(epoch, enabled) {
    await c.query(
      `INSERT INTO release_control_events(id,epoch,action,actor,"at") VALUES($1,$2,$3,'synthetic',clock_timestamp())`,
      [randomUUID(), epoch, enabled ? 'WRITES_ENABLED' : 'WRITES_DISABLED'],
    );
  }
  async function start(epoch, kind, revision = version + '-' + kind) {
    if (kind === 'CRB') return recovery(dir, build, cluster.url(db), epoch, conf);
    const name = 'tw:' + epoch + ':';
    const lease = new AoAdmission(await client(name + 'lease'), kind, revision);
    const prisma = applicationClient(NativeClient, cluster.url(db), epoch);
    const { PrismaPg } = require('@prisma/adapter-pg');
    const reader = new readerSpec.ReadClient({
      adapter: new PrismaPg({
        connectionString: cluster.url(db),
        application_name: name + 'pool',
        options: '-c default_transaction_read_only=on',
      }),
    });
    let app;
    try {
      const { prepareR2 } = require('../../dist/src/ao/r2-application');
      // As release.ts does: the legacy application reads through the AO field
      // projection. Inside a rollback callback the fixture's own (projected)
      // transaction view is served instead.
      const { projectFields } = require('../../dist/src/ao/legacy-fields');
      const integrated = await prepareR2(c, lease, fixtureReader(projectFields(reader)), prisma, conf);
      app = integrated.app;
      assert.deepEqual(integrated.controllers, results.r2.controllers);
      assert.deepEqual(integrated.diagnostics, results.r2.diagnostics);
      (results.integratedStarts ??= []).push({
        epoch,
        host: 'AppModule',
        diagnostics: integrated.diagnostics.matched,
      });
      await app.listen(0, '127.0.0.1');
      return {
        app,
        origin: await app.getUrl(),
        close: async () => {
          await app.close();
          await Promise.all([reader.$disconnect(), prisma.$disconnect()]);
          await lease.stop();
        },
      };
    } catch (err) {
      await app?.close();
      await Promise.all([reader.$disconnect(), prisma.$disconnect()]);
      await lease.stop();
      throw err;
    }
  }
  try {
    const src = await client('verify', 'tier_s');
    const base = await catalog(src),
      actual = await catalog(c);
    await src.end();
    const differences = Object.keys({ ...base, ...actual }).filter((k) => base[k] !== actual[k]);
    assert.ok(differences.every((k) => k === 'con:financial_batches.financial_batches_chk'));
    const restored = require('../../dist/src/ao/catalog');
    assert.equal(restored.catalogDigest(await restored.catalog(c)), digest(base));
    results.checks.push('native restore catalog');
    results.extensions = await installExtensions(c, major, exceptions);
    results.extensions.replay = (await installExtensions(c, major, exceptions)).replay;
    assert.equal(results.extensions.replay, 'verified-no-op');
    const ordered = process.argv[2] === '--ordered-18';
    manifestHash = checkOrderProof(await restored.catalog(c), major, ordered);
    results.catalogProfile = { ordered, manifestHash, rejected: ['permutation', 'owner', 'type'] };
    // Exercise the actual R2 entry point with only disposable credentials.
    // A fully matching AO catalog without an approved epoch must still stop.
    assert.equal(require('../../package.json').scripts['start:prod'], 'node dist/src/main.js');
    const boot = spawnSync(
      process.execPath,
      ['--require', './test/security/lib/egress-guard.cjs', 'dist/src/main.js'],
      {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TZ: 'UTC',
          NODE_ENV: 'production',
          PORT: '0',
          JWT_SECRET: secret(),
          JWT_REFRESH_SECRET: secret(),
          JWT_REFRESH_DIGEST_SECRET: secret(),
          FINANCE_PREVIEW_SECRET: secret(),
          DATABASE_URL: cluster.url(db),
        },
        timeout: 45000,
        encoding: 'utf8',
      },
    );
    assert.equal(boot.status, 1);
    assert.match(boot.stdout + boot.stderr, /AO_REFUSED_BUILD/);
    results.noEpoch = { status: 'REFUSED', exit: boot.status };
    const { tokens, ids } = await fixture(c, conf);
    process.env.PLATFORM_ADMIN_ENABLED = 'true';
    const all = await layout(c);
    const capture = async () => ({
      cat: digest(await catalog(c)),
      rows: await fingerprint(c, all, exceptions),
    });
    const path = '/profile-notes?ownerType=EMPLOYEE&ownerId=' + ids.A;
    const payload = (text, isPrivate = true) => ({ ownerId: ids.A, ownerType: 'EMPLOYEE', text, isPrivate });
    async function http(who, method, route, status, body) {
      const res = await fetch(live.origin + '/api/v1' + route, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(who ? { Authorization: 'Bearer ' + tokens[who] } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const content = await res.json();
      assert.equal(
        res.status,
        status,
        [who, method, route.split('?')[0], res.status, content?.code ?? content?.error].join(' '),
      );
      if ((route === path || route.startsWith('/platform/financial-review?')) && status === 200) assert.match(res.headers.get('cache-control'), /no-store/);
      results.http.push([
        who || 'anonymous',
        method,
        route.split('?')[0].replace(/[a-f0-9-]{36}/g, ':id'),
        status,
      ]);
      return content;
    }
    await assert.rejects(start('one', 'NEW'), /AO_REFUSED_BUILD/);
    await control('bad-revision', 'NEW');
    results.fullApplication = await (await import('./release.mjs')).releaseTest({
      c, url:cluster.url(db), tokens, secrets, capture, writes, manifestHash,
    });
    await control('one', 'NEW');
    await c.query(`INSERT INTO applicants (id,"firstName","lastName",email,phone,"updatedAt","agencyId","tenantId")
       VALUES ('sample','Test','Applicant','stage@example.invalid','000',now(),'agA','A');`);
    const integrated = {
      readerSpec,
      c,
      client,
      url: cluster.url(db),
      revision: version + '-NEW',
      conf,
      tokens,
      ids,
      capture,
      writes,
      NativeClient,
    };
    results.mappedStartup = await (
      await import('./boot.mjs')
    ).boot({ ...integrated, nativeDir: readerSpec.nativeDir, secrets });
    results.r2 = await runR2(integrated);
    await assert.rejects(start('one', 'NEW', '1a0280f'), /AO_REFUSED_BUILD/);
    const before = await capture();
    results.matrices = await roles(NativeClient, dir, cluster.url(db));
    assert.deepEqual(await capture(), before);
    live = await start('one', 'NEW');
    assert.deepEqual(await capture(), before);
    await assert.rejects(start('two', 'CRB'), /AO_REFUSED_OVERLAP/);
    results.checks.push('unknown build refused', 'overlap refused', 'startup read only');
    await http(null, 'GET', path, 401);
    await http('alice', 'GET', path, 200);
    await http('alice', 'POST', '/profile-notes', 503, payload('closed'));
    await http(null, 'POST', '/auth/login', 503, { email: 'user@example.invalid', password: 'example' });
    await http(null, 'POST', '/auth/refresh', 503, { refreshToken: 'invalid' });
    await http('admin', 'PATCH', '/notifications/read-all', 503);
    await writes('one', true);
    const mail = live.app.get(require('../../dist/src/email/email.service').EmailService);
    const send = mail.sendTwoFactorCode;
    const mailbox = [];
    mail.sendTwoFactorCode = async (to, name, code) => {
      mailbox.push({ to, code });
    };
    try {
      const manualChecks = await (await import('./manual-expiry-export.mjs')).manualExpiryExport(c,http,ids,live,tokens,writes);
      const reviewChecks = await (await import('./financial-review.mjs')).reviewChecks(c, http, ids, writes);
      const deliveryChecks = await (await import('./mail-delivery.mjs')).mailDelivery(c,live,writes,ids);
      results.guardedWrites = await verifyR2Writes(c, http, ids, capture, tokens, mailbox);
      Object.assign(results.guardedWrites, manualChecks, reviewChecks, deliveryChecks);
      Object.assign(results.guardedWrites, await (await import('./company-http.mjs')).companyWrites(c, http));
      Object.assign(results.guardedWrites, await (await import('./operations-http.mjs')).operationWrites(c, http, ids));
      Object.assign(results.guardedWrites, await (await import('./settings-http.mjs')).settingsWrites(c, http,live,tokens));
      Object.assign(results.guardedWrites, await (await import('./requirements-http.mjs')).requirementWrites(c, http));
      Object.assign(results.guardedWrites, await (await import('./permit-http.mjs')).permitWrites(c, http, ids));
      Object.assign(results.guardedWrites, await (await import('./recycle-http.mjs')).recycleWrites(c,http,ids));
      Object.assign(results.guardedWrites, await (await import('./backup-http.mjs')).backupWrites(c,http,live,tokens));
      Object.assign(results.guardedWrites, await (await import('./locks-http.mjs')).lockWrites(c,http,ids));
      Object.assign(results.guardedWrites, await (await import('./broadcast-http.mjs')).broadcastWrites(c,http,live));
      Object.assign(results.guardedWrites, await (await import('./directory-http.mjs')).directoryWrites(c,http,live));
      Object.assign(results.guardedWrites, await (await import('./recovery-http.mjs')).recoveryWrites(c,http,live));
      Object.assign(results.guardedWrites, await (await import('./access-recovery-http.mjs')).accessRecovery(c,http,live,tokens,mailbox,mail));
      Object.assign(results.guardedWrites, await (await import('./role-http.mjs')).roleWrites(c,http,tokens,mailbox,mail));
      Object.assign(results.guardedWrites, await (await import('./tenant-http.mjs')).tenantWrites(c,http));
      Object.assign(results.guardedWrites, await (await import('./account-http.mjs')).accountWrites(c,http,live,tokens));
      Object.assign(results.guardedWrites, await (await import('./draft-http.mjs')).draftWrites(c,http,live,tokens));
      Object.assign(results.guardedWrites, await (await import('./conversion-http.mjs')).conversionWrites(c, http, ids));
      Object.assign(results.guardedWrites, await (await import('./applicant-http.mjs')).applicantWrites(c, http, ids,live,tokens));
      Object.assign(results.guardedWrites, await (await import('./move-http.mjs')).moveWrites(c, http, ids));
      Object.assign(results.guardedWrites, await (await import('./workflow-notes-http.mjs')).workflowNotes(c, http, live, tokens));
      Object.assign(results.guardedWrites, await (await import('./activation-link-http.mjs')).activationLink(c, http));
      Object.assign(results.guardedWrites, await (await import('./attendance-scope-http.mjs')).attendanceScope(c, http));
      Object.assign(results.guardedWrites, await (await import('./employee-read-scope-http.mjs')).employeeReadScope(c, live, tokens, ids));
      Object.assign(results.guardedWrites, await (await import('./add-user-http.mjs')).addUser(c, http, live));
      Object.assign(results.guardedWrites, await (await import('./paused-jobs-http.mjs')).pausedJobsCheck(c, http, live));
      Object.assign(results.guardedWrites, await (await import('./ui-findings-http.mjs')).uiFindingsCheck(c, http, { live, tokens, ids }));
      Object.assign(results.guardedWrites, await (await import('./ui-partials-http.mjs')).uiPartialsCheck(c, http, { live, tokens }));
      Object.assign(results.guardedWrites, await (await import('./pipeline-http.mjs')).pipelineWrites(c, http, ids));
      Object.assign(results.guardedWrites, await (await import('./agency-http.mjs')).agencyWrites(c, http, ids, live, tokens));
      Object.assign(results.guardedWrites, await (await import('./staff-http.mjs')).staffWrites(c, http, ids, live, tokens));
      Object.assign(results.guardedWrites, await (await import('./money-http.mjs')).moneyWrites(c, http, ids, live, tokens));
      Object.assign(results.guardedWrites, await (await import('./document-http.mjs')).documentWrites(c, http, ids, live, tokens));
      Object.assign(results.guardedWrites, await (await import('./contract-http.mjs')).contractWrites(c, http, ids, live, tokens));
      Object.assign(results.guardedWrites, await (await import('./history-http.mjs')).historyWrites(c, http, ids, live, tokens));
      Object.assign(results.guardedWrites, await (await import('./report-http.mjs')).reportWrites(c, http, ids, live, tokens));
      Object.assign(results.guardedWrites, await (await import('./fleet-http.mjs')).fleetWrites(c, http, ids, live, tokens));
      Object.assign(results.guardedWrites, await (await import('./inbox-http.mjs')).inboxWrites(c,http));
      Object.assign(results.guardedWrites, await (await import("./calendar-http.mjs")).calendarWrites(c,http,ids));
      Object.assign(results.guardedWrites, await (await import("./calendar-http.mjs")).accountWrites(c,http));
      Object.assign(results.guardedWrites, await (await import("./public-write.mjs")).publicWrites(c, http, live));
      Object.assign(results.guardedWrites, await (await import("./assignment-http.mjs")).assignmentWrites(c,http));
    } finally {
      mail.sendTwoFactorCode = send;
    }
    // Historical workflow notes keep the legacy storage and visibility policy.
    await c.query(`INSERT INTO workflows (id,name,"tenantId") VALUES ('flow','Test historical notes','A');
       INSERT INTO workflow_stages (id,"workflowId",name,"order","tenantId") VALUES ('stage','flow','Test',1,'A');
       INSERT INTO candidate_workflow_assignments(id,"candidateId","workflowId","tenantId") VALUES ('assigned','sample','flow','A');
       INSERT INTO candidate_stage_progress(id,"assignmentId","stageId","updatedAt") VALUES ('progress','assigned','stage',now());
       INSERT INTO candidate_stage_notes(id,"progressId","authorId",content,"isPrivate","updatedAt") VALUES
       ('historical-public','progress','alice','public',false,now()),('historical-private','progress','alice','private',true,now())`);
    const candidate = '/profile-notes?ownerType=CANDIDATE&ownerId=sample';
    const checkStage = async (mode) => {
      for (const who of ['alice', 'admin', 'bob', 'reader']) {
        const list = await http(who, 'GET', candidate, 200);
        assert.ok(list.some((n) => n.id === 'historical-public'));
        assert.equal(
          list.some((n) => n.id === 'historical-private'),
          ['alice', 'admin'].includes(who),
        );
      }
      await http('other', 'GET', candidate, 404);
      results.checks.push(mode + ' historical workflow visibility');
    };
    await checkStage('candidate');
    results.stage = await stageTests(c, http, ids);
    const note = await http('alice', 'POST', '/profile-notes', 201, payload('secret'));
    assert.ok(note.id);
    results.browser = [];
    const browser = async (stage) => {
      if (process.env.AO_BROWSER === '1')
        results.browser.push(await browserChecks(live.origin, tokens, path, note.id, stage));
    };
    const visible = async (who, id) => (await http(who, 'GET', path, 200)).some((n) => n.id === id);
    assert.equal(await visible('alice', note.id), true);
    assert.equal(await visible('admin', note.id), true);
    assert.equal(await visible('bob', note.id), false);
    assert.equal(await visible('reader', note.id), false);
    await http('other', 'GET', path, 404);
    await http('bob', 'PATCH', '/profile-notes/' + note.id, 404, { text: 'other' });
    await http('alice', 'PATCH', '/profile-notes/' + note.id, 409, { isPrivate: false });
    await http('alice', 'PATCH', '/profile-notes/' + note.id, 200, { text: 'edited' });
    await http('reader', 'POST', '/profile-notes', 403, payload('deny'));
    await http('other', 'POST', '/profile-notes', 404, payload('deny'));
    await http('alice', 'POST', '/profile-notes', 400, { ...payload('deny'), tenantId: 'B' });
    const pub = await http('alice', 'POST', '/profile-notes', 201, payload('ordinary', false));
    assert.ok(await visible('bob', pub.id));
    await browser('NEW');
    await http('bob', 'DELETE', '/profile-notes/' + pub.id, 403);
    results.checks.push(
      'private author and tenant administrator',
      'foreign owner and mass assignment refused',
      'no implicit publication',
    );
    const actor = await live.app
      .get(JwtStrategy)
      .validate(verify(tokens.alice, conf.accessSecret, { algorithms: ['HS256'] }));
    const raw = new NativeClient({
      adapter: new (require('@prisma/adapter-pg').PrismaPg)({
        connectionString: cluster.url(db),
        application_name: 'tw:one:pool',
      }),
    });
    try {
      const principal = await live.app
        .get(JwtStrategy)
        .validate(verify(tokens.admin, conf.accessSecret, { algorithms: ['HS256'] }));
      results.writeMatrix = await writeMatrix(
        raw,
        principal,
        ids,
        capture,
        live.app.get(require('../../dist/src/ao/access').AoAccess),
      );
      const clean = 'ao_clean_' + major;
      cluster.psql('postgres', 'CREATE DATABASE ' + clean);
      tool('pg_restore', '--schema-only', '--exit-on-error', '-d', clean, backup);
      results.services = await (
        await import('./services.mjs')
      ).exerciseServices(
        live.app,
        readerSpec.ReadClient,
        cluster.url(db),
        principal,
        ids,
        capture,
        cluster.url(clean),
        results.writeMatrix.cases,
      );
      results.references = await testReferences(live.app, actor, ids, raw);
      results.dependants = await edgeActions(raw);
    } finally {
      await raw.$disconnect();
    }
    results.checks.push('unreviewed model, raw and read-only mutations denied');
    // Probe the real authorization transaction from a separate PG connection.
    const { AoAccess, owner } = require('../../dist/src/ao/access');
    const locks = [
      ['employees', 'id', ids.A],
      ['users', 'id', actor.id],
      ['agencies', 'id', actor.agencyId],
      ['tenants', 'id', actor.tenantId],
      ['tenant_memberships', 'id', actor.membershipId],
      ['roles', 'id', actor.roleId],
      ['role_permissions', 'roleId', actor.roleId],
    ];
    const probe = ([table, column, value]) =>
      c.query(`SELECT 1 FROM "${table}" WHERE "${column}"=$1 FOR NO KEY UPDATE NOWAIT`, [value]);
    await live.app.get(AoAccess).run(actor, true, 'employees:update', async (tx) => {
      await owner(tx, 'EMPLOYEE', ids.A, actor.tenantId);
      const blocked = await c.query(
        "SELECT pg_try_advisory_xact_lock(hashtextextended('tw:tenant-authz:A',0)) AS ok",
      );
      assert.equal(blocked.rows[0].ok, false);
      for (const row of locks) await assert.rejects(probe(row), { code: '55P03' });
    });
    for (const row of locks) assert.ok((await probe(row)).rowCount > 0);
    results.locks = locks.map(([table]) => table);
    results.checks.push('concurrent role, session, owner and tenant changes blocked until commit');
    await c.query('UPDATE employees SET "tenantId"=$1 WHERE id=$2', ['B', ids.A]);
    await http('alice', 'GET', path, 404);
    await http('other', 'GET', path, 404);
    await c.query('UPDATE employees SET "tenantId"=$1 WHERE id=$2', ['A', ids.A]);
    results.checks.push('inconsistent tenant and agency rejected from both tenants');
    const side = live.app.get(AoSideTables);
    const contracts = '/employees/' + ids.A + '/contracts';
    const refusal = (status) => (e) => e.getStatus?.() === status;
    await assert.rejects(side.link(actor, ids.A, ids.contract, 'bad'), refusal(404));
    await side.link(actor, ids.A, ids.contract, 'doc');
    await assert.rejects(side.link(actor, ids.A, ids.contract, 'doc'), refusal(409));
    assert.equal((await http('alice', 'GET', contracts, 200))[0].terminationDocumentId, 'doc');
    await http('other', 'GET', contracts, 404);
    await assert.rejects(side.vehicle(actor, 'foreign', 'VEHICLE_MOT_EXPIRING', 's'), refusal(404));
    await assert.rejects(side.vehicle(actor, 'car', 'OTHER', 's'), refusal(400));
    const events = Object.values(require('@prisma/client').NotificationType).filter((t) =>
      t.startsWith('VEHICLE_'),
    );
    assert.equal(events.length, 9);
    for (const ev of events) assert.equal(await side.vehicle(actor, 'car', ev, '1'), 1);
    assert.equal(await side.vehicle(actor, 'car', events[0], '1'), 0);
    // Spring DST change. Saturday and Sunday rows become visible together on Monday at 08:00 CEST.
    await c.query(`UPDATE vehicle_notifications SET "createdAt"='2026-03-28 11:00Z' WHERE "recipientUserId"='alice'`);
    for (const [at, expected] of [['2026-03-28T13:00Z',0],['2026-03-29T10:00Z',0],
      ['2026-03-30T05:59Z',0],['2026-03-30T06:00Z',9]]) {
      assert.equal((await side.notifications(actor,0,20,new Date(at))).length,expected);
    }
    const notices = await http('alice', 'GET', '/notifications', 200);
    assert.equal(notices.length, 9);
    assert.equal((await http('bob', 'GET', '/notifications', 200)).length, 0);
    assert.equal((await c.query('SELECT 1 FROM notifications WHERE "userId"=\'alice\'')).rowCount, 0);
    const deferred = await side.defer(actor, new Date('2026-12-26T11:00:00Z'));
    assert.equal(await side.releaseDue(actor, deferred, new Date('2026-12-28T06:59:59Z')), false);
    const outbox = async () =>
      (await c.query('SELECT 1 FROM notification_email_outbox WHERE "userId"=\'alice\'')).rowCount;
    assert.equal(await outbox(), 0);
    results.checks.push(
      'contract document scoped',
      'duplicate link refused',
      '9 vehicle kinds isolated',
      'deferral not released early',
    );
    const attendance = async (month, status, who = 'alice') =>
      http(who, 'POST', '/attendance', status, {
        employeeId: ids.A,
        date: '2028-0' + month + '-15',
        status: 'PRESENT',
        checkIn: '08:00',
        checkOut: '16:00',
      });
    await attendance(1, 201);
    await attendance(2, 400);
    await attendance(3, 400);
    await attendance(4, 403, 'reader');
    await attendance(4, 404, 'other');
    await http('admin', 'POST', '/attendance/lock', 404, {});
    await http('admin', 'POST', '/backup/restore', 503, {});
    await http('admin', 'POST', '/backup/cleanup', 503, {});
    results.checks.push(
      'normal attendance write',
      'legacy lock',
      'extension lock',
      'unsafe operations refused',
    );
    results.payroll = [await payroll(c, http, ids.A, 'NEW')];
    results.races = { NEW: await race(c, http, ids.A, 8) };
    const unknown = await client('unknown');
    try {
      await http('alice', 'POST', '/profile-notes', 503, payload('unknown writer'));
    } finally {
      await unknown.end();
    }
    await c.query(`UPDATE tenant_memberships SET status='SUSPENDED' WHERE id='m-alice'`);
    await http('alice', 'GET', path, 401);
    await assert.rejects(live.app.get(AoNotes).create(actor, payload('revoked')), refusal(403));
    await c.query(`UPDATE tenant_memberships SET status='ACTIVE' WHERE id='m-alice'`);
    await c.query(
      `DELETE FROM role_permissions WHERE "roleId"='HR Manager' AND "permissionId"=(SELECT id FROM permissions WHERE name='employees:update')`,
    );
    await http('alice', 'POST', '/profile-notes', 403, payload('revoked'));
    await c.query(
      `INSERT INTO role_permissions SELECT 'HR Manager',id FROM permissions WHERE name='employees:update'`,
    );
    results.checks.push(
      'unknown session blocks writes',
      'revoked session',
      'stale principal denied',
      'live permission revoked',
    );

    // Drain the prior server and exercise the additions on the complete
    // R2 module graph with the same database, epoch, roles and real JWTs.
    await live.close();
    live = null;
    await runR2(integrated, async (server) => {
      live = server;
      try {
        // Inject a late failure after the real authorized deletion, before commit.
        // The customer test then reads from an independent connection.
        const rollbackArchive = async (data) => {
          const { archiveLock, purgeArchive } = require('../../dist/src/ao/archive');
          const principal = await live.app.get(JwtStrategy).validate(
            verify(tokens.admin, conf.accessSecret, { algorithms: ['HS256'] }),
          );
          const abort = new Error('R4 injected failure after archive removal');
          await assert.rejects(live.app.get(AoAccess).run(principal, true, 'documents:delete', async tx => {
            await archiveLock(tx, principal);
            const result = await purgeArchive(tx, principal, data);
            assert.equal(result.deleted, true);
            const [row] = await tx.$queryRaw`SELECT count(*)::int AS total FROM documents WHERE id=${data.document}`;
            assert.equal(row.total, 0);
            throw abort;
          }, ['System Admin'], 'ReadCommitted'), (e) => e === abort);
        };
        results.customer = await customer(c, http, ids, note.id, rollbackArchive);
        results.customer.host = 'AppModule';
        if (process.env.AO_BROWSER === '1')
          results.customer.browser = await customerBrowser(live.origin, tokens, path, ids);
      } finally {
        live = null;
      }
    });
    live = await start('one', 'NEW');
    // Simulate a legacy deletion. No historical data is used, only the newly created test record.
    const { parent } = require('../../dist/src/ao/references');
    let removed;
    await live.app.get(AoAccess).run(actor, true, 'employees:update', async (tx) => {
      await parent(tx, actor, 'employment_contract_termination_links.documentId', 'doc');
      removed = c.query("DELETE FROM documents WHERE id='doc'");
      removed.catch(() => {});
      const deadline = Date.now() + 6000;
      for (;;) {
        const [waiter] = await tx.$queryRaw`SELECT EXISTS (SELECT FROM pg_locks l
         WHERE NOT l.granted AND pg_backend_pid()=ANY(pg_blocking_pids(l.pid))) AS blocked`;
        if (waiter.blocked) break;
        assert.ok(Date.now() < deadline, 'legacy deletion did not wait for the O3 reference lock');
        await new Promise((r) => setTimeout(r, 20));
      }
    });
    assert.equal((await removed).rowCount, 1);
    results.checks.push('O3 legacy document delete waited for reference lock');
    const unavailable = (await http('alice', 'GET', contracts, 200))[0];
    assert.equal(unavailable.terminationDocumentId, null);
    assert.equal(unavailable.terminationDocumentLinkStatus, 'UNAVAILABLE');
    assert.equal(
      (await c.query('SELECT 1 FROM employment_contract_termination_links WHERE "documentId"=$1', ['doc']))
        .rowCount,
      1,
    );
    results.checks.push('orphaned termination link retained and redacted');

    await writes('one', false);
    await http('alice', 'POST', '/profile-notes', 503, payload('disabled'));
    await live.close();
    live = null;
    try {
      results.rollbackFixture = await fill(raw, c, ids, note.id, version + '-NEW');
    } finally {
      await raw.$disconnect();
    }
    await control('two', 'CRB');
    const rollback = await capture();
    // Back up the state with new writes and restore each format to a fresh DB.
    results.restores = [];
    for (const format of ['custom', 'plain']) {
      const file = join(cluster.root, 'rollback.' + format);
      const target = 'verified_' + format;
      tool('pg_dump', '--format=' + format, '-f', file, db);
      cluster.psql('postgres', 'CREATE DATABASE ' + target);
      if (format === 'custom') tool('pg_restore', '--exit-on-error', '-d', target, file);
      else tool('psql', '-X', '-v', 'ON_ERROR_STOP=1', '-q', '-d', target, '-f', file);
      const copy = await client('verify', target);
      try {
        assert.equal(restored.catalogDigest(await restored.catalog(copy)), results.extensions.post);
        const state = await fingerprint(copy, all, exceptions);
        for (const key of ['count', 'tables', 'orphans', 'microseconds', 'sequences', 'triggerCount'])
          assert.deepEqual(state[key], rollback.rows[key], key);
        results.restores.push({
          format,
          rows: state.count,
          tables: Object.keys(state.tables).length,
          triggerCount: state.triggerCount,
        });
      } finally {
        await copy.end();
      }
    }
    results.checks.push('post-write custom and plain backup restoration');
    await assert.rejects(recovery(dir, { ...build, entry: '0'.repeat(64) }, cluster.url(db), 'two', conf), {
      name: 'AssertionError',
    });
    await assert.rejects(
      recovery(dir, { ...build, artifact: '0'.repeat(64) }, cluster.url(db), 'two', conf),
      /CRB artifact changed/,
    );
    live = await start('two', 'CRB');
    results.recovery = {
      entry: build.entry,
      artifact: build.artifact,
      legacy: build.legacy,
      schema: build.schema,
      process: 'separate',
      kind: build.kind,
    };
    assert.deepEqual(await capture(), rollback);
    assert.equal(await visible('alice', note.id), false);
    assert.equal(await visible('admin', note.id), false);
    assert.ok(await visible('alice', pub.id));
    await http('other', 'GET', path, 404);
    assert.equal((await http('alice', 'GET', '/notifications', 200)).length, 0);
    assert.equal('terminationDocumentId' in (await http('alice', 'GET', contracts, 200))[0], false);
    await http('alice', 'POST', '/profile-notes', 503, payload('closed', false));
    await checkStage('fallback');
    await browser('CRB');
    await http('admin', 'POST', '/company-tools/catalog', 404, { data: {} });
    await writes('two', true);
    await http('alice', 'POST', '/profile-notes', 403, payload('disabled-private'));
    await http('alice', 'PATCH', '/profile-notes/' + note.id, 404, { text: 'bad' });
    await http('admin', 'POST', '/notifications/release', 404, {});
    await http('admin', 'POST', '/backup/restore', 404, {});
    await http('admin', 'GET', '/private-profile-notes/' + note.id, 404);
    await http('reader', 'POST', '/profile-notes', 403, payload('denied', false));
    await http('other', 'POST', '/profile-notes', 404, payload('foreign', false));
    await http('alice', 'POST', '/attendance', 400, {
      employeeId: ids.A,
      date: '2028-02-31',
      status: 'PRESENT',
    });
    assert.equal(await outbox(), 0);
    await attendance(2, 400);
    await attendance(3, 400);
    results.payroll.push(await payroll(c, http, ids.A, 'CRB'));
    results.races.CRB = await race(c, http, ids.A, 9);
    const past = await capture();
    const notice = await http(
      'alice',
      'POST',
      '/profile-notes',
      201,
      payload('created during rollback', false),
    );
    await attendance(4, 201);
    const changed = await capture();
    assert.equal(past.cat, changed.cat);
    const changedTables = Object.keys(past.rows.tables).filter(
      (t) => past.rows.tables[t] !== changed.rows.tables[t],
    );
    assert.ok(changedTables.includes('profile_notes') && changedTables.includes('attendance_records'));
    assert.ok(changedTables.every((t) => ['profile_notes', 'attendance_records', 'audit_logs'].includes(t)));
    results.rollbackWrites = changedTables;
    results.checks.push(
      'fallback startup read only',
      'fallback private notes hidden',
      'fallback side tables hidden',
      'fallback worker closed',
      'fallback dual payroll locks',
      'fallback public writes only',
    );
    await writes('two', false);
    await live.close();
    live = null;
    await control('three', 'NEW');
    const resumed = await capture();
    results.unchangedAdditionalTables = unchanged(rollback, resumed);
    for (const t of results.extensions.tables)
      assert.equal(rollback.rows.tables[t], resumed.rows.tables[t], t);
    results.extensions.preserved = true;
    live = await start('three', 'NEW');
    assert.deepEqual(await capture(), resumed);
    assert.ok(await visible('alice', notice.id));
    const after = await http('alice', 'GET', path, 200);
    assert.equal(after.find((r) => r.id === note.id).text, 'edited');
    assert.equal((await http('alice', 'GET', '/notifications', 200)).length, 9);
    await checkStage('resumed');
    await browser('RESUMED');
    await writes('three', true);
    const worker = live.app.get(AoSideTables);
    assert.equal(await worker.releaseDue(actor, deferred, new Date('2026-12-28T07:00:00Z')), true);
    assert.equal(await worker.releaseDue(actor, deferred, new Date('2026-12-28T07:00:00Z')), false);
    assert.equal(await outbox(), 1);
    await http('alice', 'DELETE', '/profile-notes/' + note.id, 200);
    assert.equal(await visible('alice', note.id), false);
    await writes('three', false);
    results.checks.push(
      'resume startup read only',
      'new and fallback notes preserved',
      'exactly one queued row, no transport',
      'private soft delete',
    );
    assert.deepEqual(
      results.integratedStarts.map((s) => s.epoch),
      ['one', 'one', 'three'],
    );
    return results;
  } finally {
    await live?.close();
    rmSync(dir, { recursive: true, force: true });
    await c.end();
  }
}
