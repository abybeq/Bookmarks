import { readFile,copyFile,cp,rm,mkdir,writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import {execFileSync} from 'node:child_process';
const store=process.argv.includes('--store');
const storeVersion=store?process.argv[process.argv.indexOf('--store')+1]:undefined;
if(store && !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(storeVersion??''))throw Error('Pass the Store version after --store');
const out=store?'.output/store-mv3':'.output/chrome-mv3';
if(store){
 await rm(out,{recursive:true,force:true});
 await cp('.output/chrome-mv3',out,{recursive:true});
 const manifest=JSON.parse(await readFile(`${out}/manifest.json`,'utf8'));
 manifest.name='better bookmarks';
 manifest.version=storeVersion;
 await writeFile(`${out}/manifest.json`,`${JSON.stringify(manifest,null,2)}\n`);
}
const manifest=JSON.parse(await readFile(`${out}/manifest.json`,'utf8'));
const baseline=JSON.parse(await readFile('reference/legacy/manifest.json','utf8'));
if(JSON.stringify(manifest.permissions?.toSorted())!==JSON.stringify(baseline.permissions.toSorted()))throw Error('Unexpected permission drift');
if(JSON.stringify(manifest.host_permissions)!==JSON.stringify(baseline.host_permissions))throw Error('Unexpected host permission drift');
await mkdir(`${out}/licenses`,{recursive:true});
for(const name of ['PRIVACY.md','THIRD_PARTY_NOTICES.md'])await copyFile(name,`${out}/${name}`);
for(const name of ['font-awesome','svelte','wxt'])await copyFile(`licenses/${name}.txt`,`${out}/licenses/${name}.txt`);
await mkdir('releases',{recursive:true});
const zip=`releases/better-bookmarks-${manifest.version}-${store?'review':'local'}.zip`;
execFileSync('python3',['-c',`import zipfile,pathlib
root=pathlib.Path('${out}')
with zipfile.ZipFile('${zip}','w',zipfile.ZIP_DEFLATED) as z:
 for p in sorted(root.rglob('*')):
  if p.is_file(): z.write(p,p.relative_to(root))
with zipfile.ZipFile('${zip}') as z:
 assert z.testzip() is None
 assert 'manifest.json' in z.namelist()
`]);
const hash=createHash('sha256').update(await readFile(zip)).digest('hex');
await writeFile(`${zip}.sha256`,`${hash}  ${zip.split('/').at(-1)}\n`);
console.log({zip,sha256:hash});
