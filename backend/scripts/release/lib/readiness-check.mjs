// Phase 7A (L-1) — run the APPLICATION'S OWN readiness check
// (src/schema/schema-readiness.ts) from the release tooling, so there is a
// single definition of "ready". The TypeScript source is transpiled in memory
// (typescript.transpileModule, the compiler already in devDependencies) and
// evaluated as a CommonJS module; it imports only node built-ins.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(join(BACKEND, 'package.json'));
let mod = null;

export function readinessModule() {
  if (mod) return mod;
  const ts = require('typescript');
  const file = join(BACKEND, 'src', 'schema', 'schema-readiness.ts');
  const js = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 } }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function (exports, require, module, __filename, __dirname) {${js}\n})`, { filename: file })(module.exports, require, module, file, dirname(file));
  mod = module.exports;
  return mod;
}

/** Read-only readiness of the database `c` is connected to, against the committed release files. */
export async function checkReadiness(c) {
  const m = readinessModule();
  return m.runReadOnlyReadiness(c, m.loadReleaseFiles(join(BACKEND, 'prisma', 'release')));
}
