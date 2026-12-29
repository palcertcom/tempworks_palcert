import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
// Keep the expected digest outside the artifact. Never execute a replacement
// entry point, generated client, loader or control file during the rehearsal.
export function artifactHash(root) {
  const hash = createHash('sha256');
  function consume(rel) {
    const file = join(root, rel);
    const info = lstatSync(file);
    if (info.isDirectory()) {
      for (const name of readdirSync(file).sort()) consume(join(rel, name));
      return;
    }
    if (!info.isFile()) throw Error('CRB_NON_REGULAR');
    const buf = readFileSync(file);
    hash.update(JSON.stringify([rel, buf.length])).update(buf);
  }
  consume('');
  return hash.digest('hex');
}
