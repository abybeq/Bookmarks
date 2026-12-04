import {execFileSync} from 'node:child_process';
import {readFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {launch,save,extensionId} from './helium.mjs';

const version=JSON.parse(await readFile('package.json','utf8')).version;
const zip=process.argv[2]??`releases/better-bookmarks-${version}-local.zip`;
const archiveHash=createHash('sha256').update(await readFile(zip)).digest('hex');
assert.equal((await readFile(`${zip}.sha256`,'utf8')).split(' ')[0],archiveHash);
const unpacked=`output/release-unpacked-${archiveHash.slice(0,12)}`;
await mkdir(unpacked,{recursive:true});
execFileSync('python3',['-m','zipfile','-e',zip,unpacked]);
const manifest=JSON.parse(await readFile(`${unpacked}/manifest.json`,'utf8'));
const baseline=JSON.parse(await readFile('reference/legacy/manifest.json','utf8'));
assert.deepEqual(manifest.permissions.toSorted(),baseline.permissions.toSorted());
assert.deepEqual(manifest.host_permissions,baseline.host_permissions);
for(const path of ['PRIVACY.md','THIRD_PARTY_NOTICES.md','fonts/OFL.txt','licenses/font-awesome.txt','licenses/svelte.txt','licenses/wxt.txt'])assert((await readFile(`${unpacked}/${path}`)).length>100);
const report={archive:zip,sha256:archiveHash,permissions:manifest.permissions,errors:[],checks:[]};
const run=await launch(`output/helium-release-${Date.now()}`,[unpacked]);report.browser=run.version;
try {
 const page=await run.context.newPage();page.on('pageerror',e=>report.errors.push(e.message));
 page.on('console',msg=>{if(/violates.*Content Security Policy|Refused.*Content Security Policy/i.test(msg.text()))report.errors.push(msg.text());});
 await run.context.route('https://a.favicon.im/**',r=>r.fulfill({status:404,body:''}));
 await page.goto('chrome://newtab/');
 await page.waitForSelector('.empty-state');
 assert.equal(await page.evaluate(()=>chrome.runtime.id),extensionId(unpacked),'Chrome new-tab override did not load this release');
 const link=await page.evaluate(async()=>{
  const folder=await chrome.bookmarks.create({parentId:'2',title:'Smoke folder'});
  return chrome.bookmarks.create({parentId:folder.id,title:'Smoke bookmark',url:'https://example.test/smoke'});
 });
 await page.waitForSelector(`[data-item-id="${link.parentId}"]`);
 await page.locator(`[data-item-id="${link.parentId}"]`).click();
 await page.waitForSelector(`[data-item-id="${link.id}"]`);
 await page.keyboard.type('Smoke');
 await page.waitForSelector(`.bookmarks-section [data-item-id="${link.id}"]`);
 await page.screenshot({path:'output/release-smoke.png'});
 report.checks=['SHA-256 and ZIP integrity','MV3 permissions/hosts unchanged','All privacy/font/artwork/framework license texts included','Actual unzipped artifact loaded in isolated Helium','Native chrome://newtab override resolves to this release extension ID','Native saved folder and bookmark rendered, navigation and search work','No page/CSP errors in smoke scenario'];
 assert.equal(report.errors.length,0);
} finally {await run.context.close();await save('output/release-verification.json',report);}
console.log(JSON.stringify(report,null,2));
