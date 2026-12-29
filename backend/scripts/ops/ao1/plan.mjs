import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export const hash = (value) => createHash('sha256').update(value).digest('hex');
export const digest = (value) => hash(JSON.stringify(value));
export function refuse(ok, code) {
  if (!ok) throw Error('AO1_' + code);
}
const pinned = (path, expected) => {
  const data = readFileSync(path, 'utf8');
  refuse(hash(data) === expected, 'FILE_DIGEST');
  return data;
};
const dir = 'prisma/release/';
const extensionLock = 'c93f4fcb19509644c533c2e4067cf2881388dd8eb56f10dc138402c525ad50f3';
export function plan() {
  const historical = JSON.parse(
    pinned(dir + 'release-manifest.json', 'c52a622ebeefc2173e40df09f793c82bd040830fb4bd75e4643604fc7ed11b74'),
  ).historical;
  pinned(dir + 'expected-schema.json', 'd307cab1d9d3099d675a0fcf294e3998fbd84645fae38f4e362e9d48c594ae7a');
  pinned(
    dir + 'fk-validation-exceptions.json',
    '4cfefe375227f5c789d6d7d501e4c284d8e025aaa119e27a1468e43550865c3b',
  );
  pinned(
    dir + 'reconciliation/production-r1.json',
    '25fe37795e06bb1db1807c13ed7b98cb29fbbefdbe000a3255727150be8181d2',
  );
  const path = dir + 'ao/';
  const lock = JSON.parse(
    pinned(path + 'tier-s.lock.json', '34e6adddada2f1a99c381e25ca1085cf60c255e315d6bac526a67dc18bd54fca'),
  );
  const extra = JSON.parse(pinned(path + 'extensions/lock.json', extensionLock));
  const ordered = JSON.parse(
    pinned(
      new URL('ordered-18.json', import.meta.url),
      '70692ac8a325f1e175c12a41ad29d47ebf66341393935d45ddcdff5fc9101d0f',
    ),
  );
  pinned(path + 'ao-spec.json', lock.spec);
  pinned(path + 'tier-s.prisma', lock.prisma);
  pinned(path + 'application.prisma', lock.application);
  pinned(path + 'r2-operations.json', 'f0524a22f274fdcc7904ab768a8a9b67078a5120e17fde96edb7dffd9164a1f8');
  pinned(
    path + 'extensions/customer.prisma',
    'c327a176429b78f0f37259ac81989995e6f792d4e7e5791828152ab0f93bc3c3',
  );
  pinned('dist/ao-clients/generated-ao-client/schema.prisma', lock.application);
  pinned(
    'dist/ao-clients/read-client/schema.prisma',
    'b3613621664efe839e37094c3813f1119b20ccba90b8793fc7f819962368d46d',
  );
  const managed = JSON.parse(
    pinned(
      new URL('managed-18.json', import.meta.url),
      '716377c43b9367dcc273bd1d17f54cee2a5db41671c6c2f1d818fb117e546d09',
    ),
  );
  const { ordered18, managed18, layoutManifest } = require('../../../dist/src/ao/admission');
  const { releaseRevision } = require('../../../dist/src/ao/release');
  const scripts = [
    ...lock.descriptors,
    { file: 'extensions/004-customer.sql', hash: extra[18].sql, count: 8 },
  ].map((s, i) => {
    // Only the exact four reviewed byte streams can reach this simple splitter.
    const commands = pinned(path + s.file, s.hash)
      .replace(/^--.*$/gm, '')
      .split(';')
      .map((x) => x.trim())
      .filter(Boolean);
    refuse(
      commands.length === s.count &&
        commands.every((sql) => /^CREATE (UNIQUE )?INDEX CONCURRENTLY /.test(sql) === (i === 2)),
      'SQL_COUNT',
    );
    return { ...s, commands, spec: i === 3 ? extensionLock : lock.spec };
  });
  refuse(managed.pre === managed18.pre && managed.post === managed18.post, 'MANAGED_LAYOUT');
  const profiles = [16, 18, 'ordered-18', 'managed-18'].map((label) => {
    const major = typeof label === 'number' ? label : 18;
    const variant = label === 'managed-18' ? managed18 : label === 'ordered-18' ? ordered18 : null;
    const p = variant ?? lock[major];
    const post = variant?.post ?? extra[major].post;
    const steps = label === 'managed-18' ? managed.steps : label === 'ordered-18' ? ordered.steps : p.steps;
    refuse(
      steps.length === 94 && steps[93] === (variant?.base ?? p.post) && scripts[3].hash === extra[major].sql,
      'PLAN',
    );
    return { label, major, pre: p.pre, steps, post, manifest: layoutManifest(post) };
  });
  return { lock, historical, scripts, profiles, revision: releaseRevision() };
}

export function identify(p, major, signature) {
  for (const profile of p.profiles.filter((v) => v.major === major)) {
    if (signature === profile.pre) return { profile, stage: 0 };
    if (signature === profile.post) return { profile, stage: 102 };
    // 001 + 002 are committed together. Only exact, valid index prefixes can resume.
    for (let stage = 89; stage <= 94; stage++)
      if (signature === profile.steps[stage - 1]) return { profile, stage };
  }
  throw Error('AO1_UNRECOGNIZED_CATALOG');
}
