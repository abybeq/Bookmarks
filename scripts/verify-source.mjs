import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
const baseline = JSON.parse(await readFile('reference/baseline.json','utf8'));
const sha = data => createHash('sha256').update(data).digest('hex');
if (sha(await readFile('reference/current-v2.zip')) !== baseline.archive_sha256) throw Error('Snapshot ZIP mismatch');
const changed = [];
for (const [path,hash] of Object.entries(baseline.files)) {
  for (const root of [baseline.archived_source ?? baseline.source,resolve('reference/legacy')]) {
    if (sha(await readFile(resolve(root,path))) !== hash) changed.push({root,path});
  }
}
console.log(JSON.stringify({checked:Object.keys(baseline.files).length,changed},null,2));
if (changed.length) process.exitCode = 1;
