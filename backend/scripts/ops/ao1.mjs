// Explicit operator process. Never imported by the server or its entrypoint.
import { createInterface } from 'node:readline/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { predeploy, validateDestination, validateIds } from './ao1/predeploy.mjs';
import { run, refuse } from './ao1/engine.mjs';

process.chdir(resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
const require = createRequire(import.meta.url);
const emit = (obj) => console.log(JSON.stringify(obj));
let db;
try {
  let [mode, ticket, backup, actor, flag, ...rest] = process.argv.slice(2);
  const guided = mode === 'AO1-APPLY' && ticket === '--guided' && backup === undefined;
  const automatic = mode === 'PRE_DEPLOY';
  if (automatic) {
    refuse(ticket === undefined, 'JOB_ARGUMENTS');
  } else if (guided) {
    refuse(process.stdin.isTTY && process.stdout.isTTY, 'INTERACTIVE_CONSOLE_REQUIRED');
  } else if (mode === 'AO1-CHECK') {
    refuse(ticket === undefined, 'CHECK_ARGUMENTS');
  } else {
    refuse(
      mode === 'AO1-APPLY' && !rest.length && flag === '--backup-verified-writers-stopped',
      'EXPLICIT_APPLY',
    );
    refuse(/^\d{10}\.[a-f0-9]{64}$/.test(ticket ?? ''), 'RECEIPT');
    validateIds(backup, actor);
  }
  refuse(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'TLS_DISABLED');
  const url = process.env.AO1_DATABASE_URL;
  refuse(url && !/[\r\n]/.test(url), 'MISSING_AO1_DATABASE_URL');
  const u = new URL(url);
  const local = u.hostname === '127.0.0.1' && /^\/ao_lab_(16|18)$/.test(u.pathname);
  refuse(
    u.port &&
      u.password &&
      /^\/[a-zA-Z0-9_-]+$/.test(u.pathname) &&
      !u.hostname.includes('%') &&
      (local || u.hostname.endsWith('.db.ondigitalocean.com')),
    'TARGET_URL',
  );
  refuse(u.search === (local ? '?sslmode=disable' : '?sslmode=verify-full'), 'TLS_MODE');
  const endpoint = [u.hostname, u.port, u.pathname];
  if (automatic) validateDestination(endpoint, process.env);
  const { connectionFor } = require('../../dist/src/ao/release');
  const config = connectionFor(url);
  refuse(local || config.ssl?.rejectUnauthorized === true, 'TLS_REQUIRED');
  const { Client } = require('pg');
  db = new Client({
    ...config,
    application_name: mode,
    options:
      '-c default_transaction_read_only=on -c search_path=public -c timezone=UTC -c row_security=off -c lock_timeout=2000 -c statement_timeout=60000 -c idle_in_transaction_session_timeout=60000',
  });
  db.on('error', () => {
    process.exitCode = 1;
  });
  await db.connect();
  let finished = false;
  if (automatic) {
    emit(await predeploy(db, { local, endpoint }, process.env, emit));
    finished = true;
  }
  if (guided) {
    const review = await run(db, { mode: 'AO1-CHECK', local, endpoint }, emit);
    emit(review);
    if (review.status === 'VERIFIED_NOOP') finished = true;
    else {
      ticket = review.receipt;
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        backup = await rl.question('Verified restore test reference (no secrets): ');
        actor = await rl.question('Approved operator ID (no secrets): ');
        validateIds(backup, actor);
        const confirmation = await rl.question(
          'Only after separate approval, verified restore and stopping all writers. Type APPLY followed by a space and the exact database name: ',
        );
        refuse(confirmation === 'APPLY ' + u.pathname.slice(1), 'CANCELLED');
      } finally {
        rl.close();
      }
    }
  }
  if (!finished) emit(await run(db, { mode, local, endpoint, ticket, backup, actor }, emit));
} catch (e) {
  // No URLs, SQL text, credentials, constraint values or database messages in logs.
  const reason = /^AO[A-Z0-9_]+$/.test(e?.message ?? '') ? e.message : 'AO1_OPERATION_FAILED';
  const sqlState = /^[0-9A-Z]{5}$/.test(e?.code ?? '') ? e.code : undefined;
  emit({
    status: 'STOP',
    reason,
    sqlState,
    next: 'Resolve the cause and run AO1-CHECK again. No automatic retry.',
  });
  process.exitCode = 1;
} finally {
  if (db)
    await db.end().catch(() => {
      process.exitCode = 1;
    });
}
