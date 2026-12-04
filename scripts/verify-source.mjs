import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
const baseline = JSON.parse(await readFile('reference/baseline.json','utf8'));
const sha = data => createHash('sha256').update(data).digest('hex');
if (sha(await readFile('reference/current-v2.zip')) !== baseline.archive_sha256) throw Error('Snapshot ZIP mismatch');
// The v2 source folder lives outside this repository. baseline.json keeps the
// path from the day the snapshot was taken; BB_V2_SOURCE points to its current place.
const v2Source = process.env.BB_V2_SOURCE ?? resolve('../Archive/extension v2');
const changed = [];
for (const [path,hash] of Object.entries(baseline.files)) {
  for (const root of [v2Source,resolve('reference/legacy')]) {
    if (sha(await readFile(resolve(root,path))) !== hash) changed.push({root,path});
  }
}
console.log(JSON.stringify({checked:Object.keys(baseline.files).length,changed},null,2));
if (changed.length) process.exitCode = 1;
