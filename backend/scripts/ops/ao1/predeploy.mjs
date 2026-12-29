// Only called by the explicit PRE_DEPLOY job. No application startup hook.
import { run, refuse } from './engine.mjs';

export function validateIds(backup, actor) {
  for (const value of [backup, actor])
    refuse(
      /^[A-Za-z0-9][A-Za-z0-9_.-]{2,63}$/.test(value ?? '') &&
        !/^(lab|example|none|null|undefined|backup|operator|BACKUP_ID|ACTOR_ID)$/i.test(value),
      'ATTESTATION',
    );
}

// Match a separately configured destination before opening a connection.
// Do not infer it from the ordinary service's credentials or DATABASE_URL.
export function validateDestination(endpoint, env) {
  const [hostname, port, path] = endpoint;
  refuse(env.AO1_EXPECTED_TARGET === hostname + ':' + port + path, 'DEPLOY_TARGET');
  refuse(
    /^[0-9a-f]{40}$/.test(env.AO1_SERVICE_COMMIT ?? '') && !/^0+$/.test(env.AO1_SERVICE_COMMIT),
    'SERVICE_COMMIT',
  );
}

export function authorization(review, env) {
  refuse(env.AO1_APPROVAL, 'APPROVAL_REQUIRED');
  const fields = env.AO1_APPROVAL.split('|');
  const [action, revision, target, profile, until, backup, actor, attestation] = fields;
  refuse(fields.length === 8 && attestation === 'RESTORE_VERIFIED_WRITERS_STOPPED', 'ATTESTATION');
  refuse(target === env.AO1_EXPECTED_TARGET, 'APPROVAL_TARGET');
  refuse(action === (review.stage === 0 ? 'APPLY' : 'RESUME-' + review.stage), 'STAGE_APPROVAL');
  refuse(revision === env.AO1_SERVICE_COMMIT && profile === String(review.profile), 'RELEASE_APPROVAL');
  validateIds(backup, actor);
  const expires = Date.parse(until);
  refuse(
    Number.isFinite(expires) &&
      new Date(expires).toISOString() === until?.replace(/Z$/, '.000Z') &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(until),
    'APPROVAL_TIME',
  );
  return { backup, actor, window: { expires: expires / 1000, revision, action } };
}

export async function predeploy(db, { local, endpoint }, env, emit) {
  validateDestination(endpoint, env);
  const check = () => run(db, { local, endpoint, mode: 'AO1-CHECK' }, emit);
  const review = await check();
  if (review.status === 'VERIFIED_NOOP') return review;
  refuse(review.status === 'READY_FOR_REVIEW' || review.status === 'RESUME_REVIEW', 'CHECK_RESULT');
  // Never put receipts, approval contents or connection details in deploy logs.
  emit({ phase: 'CHECKED', stage: review.stage, profile: review.profile, status: review.status });
  const permit = authorization(review, env);
  const applied = await run(
    db,
    { local, endpoint, mode: 'AO1-APPLY', ticket: review.receipt, ...permit },
    emit,
  );
  refuse(applied.status === 'APPLIED_WRITES_DISABLED', 'APPLY_RESULT');
  const after = await check();
  refuse(
    after.status === 'VERIFIED_NOOP' &&
      after.profile === review.profile &&
      after.resolved === 228 &&
      after.writes === 'DISABLED',
    'POSTCHECK',
  );
  return { ...applied, postcheck: after.status };
}
