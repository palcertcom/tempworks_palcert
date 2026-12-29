import { artifactHash } from './crb-integrity.mjs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readdirSync, mkdirSync, readFileSync, writeFileSync, cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const ts = require('typescript');
export const legacy = '1a0280fc614f187a886001e6b44f0248120d24d4';
const base = fileURLToPath(new URL('../../', import.meta.url));
const original = (path) =>
  execFileSync('git', ['show', legacy + ':backend/' + path], { cwd: base, encoding: 'utf8' });
const digest = (data) => createHash('sha256').update(data).digest('hex');
export async function buildCrb(dir) {
  // Never overwrite an existing directory or follow an untrusted symlink.
  if (readdirSync(dir).length) throw new Error('Recovery build requires an empty directory');
  // Preserve the original client. Only its output path is redirected.
  const schema = original('prisma/schema.prisma');
  assert.doesNotMatch(schema, /private_profile_|notification_email_deferrals/);
  writeFileSync(
    join(dir, 'schema.prisma'),
    schema.replace('generator client {', 'generator client {\n  output = "./legacy"'),
  );
  execFileSync(join(base, 'node_modules/.bin/prisma'), ['generate', '--schema', join(dir, 'schema.prisma')], {
    cwd: base,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      CHECKPOINT_DISABLE: '1',
      DATABASE_URL: 'postgresql://localhost:1/not_used',
    },
    stdio: 'pipe',
  });
  const oldDto = original('src/profile-notes/dto/profile-note.dto.ts');
  const dto = oldDto
    .replace('import { IsEnum', 'import { IsBoolean, IsEnum')
    .replace(
      'class CreateProfileNoteDto {',
      'class CreateProfileNoteDto {\n @IsBoolean() isPrivate: boolean;',
    );
  const build = await require('esbuild').build({
    absWorkingDir: base,
    entryPoints: ['src/ao/crb.ts'],
    bundle: true,
    write: false,
    platform: 'node',
    target: 'node22',
    packages: 'external',
    metafile: true,
    plugins: [
      {
        name: 'historical-contract',
        setup(build) {
          build.onResolve({ filter: /^@prisma\/client$/ }, () => ({ path: './legacy', external: true }));
          build.onLoad({ filter: /\.ts$/ }, ({ path }) => ({
            contents: ts.transpileModule(
              path.endsWith('/profile-notes/dto/profile-note.dto.ts') ? dto : readFileSync(path, 'utf8'),
              {
                fileName: path,
                compilerOptions: {
                  target: ts.ScriptTarget.ES2021,
                  module: ts.ModuleKind.CommonJS,
                  experimentalDecorators: true,
                  removeComments: true,
                  esModuleInterop: true,
                  emitDecoratorMetadata: true,
                },
              },
            ).outputText,
            loader: 'js',
          }));
        },
      },
    ],
  });
  const entry = build.outputFiles[0].text;
  assert(
    !/private_profile_notes|notification_email_deferrals|class AoApplication|AoSideTables|AppModule|private_profile_note_events/.test(
      entry,
    ),
    'Candidate-only module in recovery bundle',
  );
  const inputs = Object.keys(build.metafile.inputs).sort();
  assert(inputs.includes('src/profile-notes/dto/profile-note.dto.ts'));
  assert(!inputs.some((i) => /\/ao\/(application|notes|side-tables)\.ts$/.test(i)));
  writeFileSync(join(dir, 'recovery.cjs'), entry);
  const controls = [
    'ao/tier-s.lock.json',
    'ao/extensions/lock.json',
    'ao/extensions/004-customer.sql',
    'ao/ao-spec.json',
    'ao/application.prisma',
    'ao/tier-s.prisma',
    'ao/001-structures.sql',
    'ao/002-columns.sql',
    'ao/003-concurrent.sql',
    'release-manifest.json',
    'reconciliation/production-r1.json',
  ];
  for (const path of controls) cpSync(join(base, 'prisma/release', path), join(dir, 'prisma/release', path));
  cpSync(join(base, 'test/security/lib/egress-guard.cjs'), join(dir, 'egress-guard.cjs'));
  const result = {
    kind: 'CRB',
    scope: 'isolated lab only',
    legacy,
    entry: digest(entry),
    schema: digest(schema),
    noteDto: digest(oldDto),
    inputs,
    controls,
    dependencies: digest(readFileSync(join(base, 'package-lock.json'))),
    compiler: ts.version,
    bundler: require('esbuild').version,
  };
  writeFileSync(join(dir, 'build.json'), JSON.stringify(result, null, 2));
  return { ...result, artifact: artifactHash(dir) };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = resolve(process.argv[2]);
  mkdirSync(dir, { recursive: true });
  console.log((await buildCrb(dir)).artifact);
}
