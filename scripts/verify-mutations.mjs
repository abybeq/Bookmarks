import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {launch,save} from './helium.mjs';

const run=await launch('output/helium-mutations-profile',['.output/chrome-mv3']);
const id=run.ids['better bookmarks v3 (local)'];
const url=`chrome-extension://${id}/newtab.html`;
const worker=run.context.serviceWorkers().find(w=>new URL(w.url()).hostname===id);
assert(worker,'Isolated v3 worker unavailable');
const files=(await readdir('.output/chrome-mv3',{recursive:true})).filter(name=>name.endsWith('.js'));
const hashes=Object.fromEntries(await Promise.all(files.map(async name=>[name,createHash('sha256').update(await readFile('.output/chrome-mv3/'+name)).digest('hex')])));
const report={started:new Date().toISOString(),browser:run.version,profile:run.profile,extensionId:id,buildScriptSha256:hashes,
 input:'Headed Helium trusted mouse/keyboard and actual file chooser; browser API, local IndexedDB and network responses are explicitly controlled in failure cases. Real Chrome bookmark trees and persisted records checked. Only synthetic isolated-profile data.',cases:[],errors:[],limitations:['Failure injection changes page-scoped browser API methods; it proves refusal handling, not an actual browser permission revocation.','File chooser supplied a memory HTML file through Playwright; no OS clipboard or external file download tested.','Favicon responses are controlled PNG/nonimage/404 fixtures; no live external service contacted.','Exact Undo TTL boundary, stack exhaustion/reload, OS clipboard cut and all cache/event combinations remain outside this suite.']};
if(process.env.BB_MUTATION_CASES){
 try{
  const previous=JSON.parse(await readFile('docs/evidence/mutations.json','utf8'));
  if(JSON.stringify(previous.buildScriptSha256)===JSON.stringify(hashes)){
   report.cases=previous.cases;
   report.previousRuns=[...(previous.previousRuns||[]),{started:previous.started,finished:previous.finished,cases:previous.cases.map(({name,status})=>({name,status}))}];
   report.limitations.push('A filtered follow-up run retains prior cases only when every production JavaScript hash matches; previousRuns records those runs.');
  }
 }catch{}
}
let page;
let faviconHandler=null;
await run.context.route('https://**/*',async route=>{
 if(new URL(route.request().url()).hostname==='a.favicon.im'&&faviconHandler) return faviconHandler(route);
 return route.fulfill({status:404,body:''});
});
async function poll(check,label,timeout=7000){const start=Date.now();while(Date.now()-start<timeout){if(await check())return;await new Promise(r=>setTimeout(r,35));}throw Error('Timed out: '+label);}
const row=id=>page.locator(`.list-item[data-item-id="${id}"]`);
const children=parent=>worker.evaluate(parent=>chrome.bookmarks.getChildren(parent),parent);
const rootTitles=async()=> (await children('2')).map(n=>n.title);
const rootIds=async()=> (await children('2')).map(n=>n.id);
const nodes=ids=>worker.evaluate(ids=>chrome.bookmarks.get(ids),ids);
const notices=()=>page.locator('.paste-notification').allTextContents();
async function fixture(){
 if(page)await page.close();
 faviconHandler=null;
 const f=await worker.evaluate(async()=>{
  for(const n of await chrome.bookmarks.getChildren('2'))await chrome.bookmarks.removeTree(n.id);
  await chrome.storage.local.clear();
  const a=await chrome.bookmarks.create({parentId:'2',title:'Alpha'}),b=await chrome.bookmarks.create({parentId:'2',title:'Beta'}),empty=await chrome.bookmarks.create({parentId:'2',title:'Empty'});
  const nested=await chrome.bookmarks.create({parentId:a.id,title:'Nested'});
  const inner=[];for(let i=0;i<2;i++)inner.push(await chrome.bookmarks.create({parentId:nested.id,title:`Inner ${i}`,url:`https://inner.test/${i}`}));
  const direct=await chrome.bookmarks.create({parentId:a.id,title:'Alpha direct',url:'https://alpha.test/direct'});
  const links=[];for(let i=0;i<4;i++)links.push(await chrome.bookmarks.create({parentId:'2',title:`Root ${i}`,url:`https://root.test/${i}`}));
  return {a:a.id,b:b.id,empty:empty.id,nested:nested.id,inner:inner.map(n=>n.id),direct:direct.id,links:links.map(n=>n.id)};
 });
 page=await run.context.newPage();page.on('pageerror',error=>report.errors.push(error.message));
 await page.addInitScript(()=>{window.__keyboardListeners=0;const add=Document.prototype.addEventListener;Document.prototype.addEventListener=function(type,...args){if(type==='keydown')window.__keyboardListeners++;return add.call(this,type,...args);};});
 await page.goto(url);await ready(7);return f;
}
async function ready(count){await page.waitForFunction(count=>window.__keyboardListeners>=3&&document.querySelectorAll('#items-grid .list-item[data-item-id]').length===count,count,{timeout:15000});}
async function menu(id){await row(id).click({button:'right'});await page.locator('#context-menu.active').waitFor();}
async function select(ids){for(const id of ids)await row(id).click({modifiers:['Shift']});assert.equal(await page.locator('.list-item.selected').count(),ids.length);}
async function deleteGroup(ids){await select(ids);await menu(ids[0]);await page.locator('#context-delete').click();await page.locator('#delete-confirm-btn').click();await poll(async()=>!(await rootIds()).includes(ids[0]),'group deletion finished');}
async function grouped(ids){await select(ids);await menu(ids[0]);await page.locator('#context-create-folder').click();}
async function undo(){await page.keyboard.press('Meta+z');}
async function upload(html,name='fixture.html'){
 await page.locator('#more-toggle').click();const choosing=page.waitForEvent('filechooser');await page.locator('#more-import').click();
 await (await choosing).setFiles({name,mimeType:'text/html',buffer:Buffer.from(html)});
}
function importHtml(){return '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p>'+[0,1,2].map(i=>`<DT><A HREF="https://import.test/${i}">Import ${i}</A>`).join('')+'</DL><p>';}
async function test(name,ids,proves,fn){
 if(process.env.BB_MUTATION_CASES&&!new RegExp(process.env.BB_MUTATION_CASES,'i').test(name))return;
 const record={name,ids,proves,status:'pending',started:new Date().toISOString()};report.cases=report.cases.filter(c=>c.name!==name);report.cases.push(record);
 try{const f=await fixture();const evidence=await fn(f);if(evidence)record.evidence=evidence;record.status='pass';}
 catch(error){record.status='fail';record.error=String(error);await page?.screenshot({path:`output/mutations-${report.cases.length}-failure.png`}).catch(()=>{});}
 console.log(record.status+': '+name+(record.error?' — '+record.error:''));await save('docs/evidence/mutations.json',report);
}
async function cacheRecords(records,version=2,replace=false){
 await worker.evaluate(async({records,version,replace})=>{
  if(replace)await new Promise((resolve,reject)=>{const req=indexedDB.deleteDatabase('faviconCache');req.onsuccess=resolve;req.onerror=()=>reject(req.error);req.onblocked=()=>reject(Error('Test favicon database blocked'));});
  await new Promise((resolve,reject)=>{const req=indexedDB.open('faviconCache',version);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('favicons'))req.result.createObjectStore('favicons',{keyPath:'domain'});};req.onerror=()=>reject(req.error);req.onsuccess=()=>{const db=req.result;const tx=db.transaction('favicons','readwrite');for(const record of records)tx.objectStore('favicons').put(record);tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>{db.close();reject(tx.error);};};});
 },{records,version,replace});
}
async function cached(domain){return worker.evaluate(domain=>new Promise((resolve,reject)=>{const req=indexedDB.open('faviconCache');req.onsuccess=()=>{const db=req.result;const read=db.transaction('favicons').objectStore('favicons').get(domain);read.onsuccess=()=>{const record=read.result;db.close();resolve({version:db.version,record});};read.onerror=()=>{db.close();reject(read.error);};};req.onerror=()=>reject(req.error);}),domain);}
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
const pngData='data:image/png;base64,'+png.toString('base64');
async function validImage(id){return row(id).locator('.list-item-icon img').evaluateAll(images=>images.some(img=>img.complete&&img.naturalWidth>0&&img.src.startsWith('data:image/png')));}

try{
 await test('Empty URL does not write or add Undo; Chrome URL with empty Name uses its title fallback',['C01','C02','U01'],['Blank URL Enter does not create or prepare false Undo','Empty bookmark Name gets Chrome page title','Chrome URL saved unchanged and its creation Undo removes only that item'],async()=>{
  const before=await rootIds();await page.evaluate(()=>{const native=chrome.bookmarks.create.bind(chrome.bookmarks);window.__createCalls=[];chrome.bookmarks.create=async data=>{window.__createCalls.push(data);return native(data);};});
  await page.mouse.click(80,600,{button:'right'});await page.locator('#body-context-add').click();await page.locator('.inline-bookmark-title').fill('Name without URL');await page.locator('.inline-bookmark-title').press('Enter');await poll(async()=>await page.locator('.inline-bookmark-item').count()===0,'blank URL inline closed');assert.deepEqual(await rootIds(),before);assert.deepEqual(await page.evaluate(()=>window.__createCalls),[]);await undo();assert.deepEqual(await rootIds(),before);
  await page.mouse.click(80,600,{button:'right'});await page.locator('#body-context-add').click();await page.locator('.inline-bookmark-url').fill('chrome://history/');await page.locator('.inline-bookmark-title').fill('');await page.locator('.inline-bookmark-title').press('Enter');
  await poll(async()=>(await children('2')).some(n=>n.url==='chrome://history/'),'native Chrome bookmark create');const created=(await children('2')).find(n=>n.url==='chrome://history/');assert.equal(created.title,'History');assert.equal((await page.evaluate(()=>window.__createCalls)).length,1);await undo();await poll(async()=>JSON.stringify(await rootIds())===JSON.stringify(before),'Chrome create Undo only newitem');return {savedTitle:created.title,savedUrl:created.url,createCalls:1};
 });
 await test('Mixed and all-folder selection excludes Add folder without writes',['M12'],['Mixed group and folder-only group menus hide Add folder','Opening and dismissing these menus preserves the complete tree'],async f=>{
  const before=await worker.evaluate(()=>chrome.bookmarks.getTree());await select([f.a,f.links[0]]);await menu(f.a);assert.equal(await page.locator('#context-create-folder').isVisible(),false);await page.keyboard.press('Escape');await page.keyboard.press('Escape');
  await select([f.a,f.b]);await menu(f.a);assert.equal(await page.locator('#context-create-folder').isVisible(),false);await page.keyboard.press('Escape');await page.keyboard.press('Escape');assert.deepEqual(await worker.evaluate(()=>chrome.bookmarks.getTree()),before);return {mixedAddFolderVisible:false,allFolderAddFolderVisible:false};
 });
 await test('Empty folder Delete is immediate and Undo restores exactly one folder',['C12','U02'],['No delete modal for an empty folder','Native empty-folder removal and one restored folder'],async f=>{
  await menu(f.empty);await page.locator('#context-delete').click();await poll(async()=>!(await rootIds()).includes(f.empty),'empty folder removed');assert.equal(await page.locator('#delete-modal-overlay.active').count(),0);
  await undo();await poll(async()=>(await children('2')).filter(n=>n.title==='Empty').length===1,'empty folder restored');
  return {restored:(await children('2')).find(n=>n.title==='Empty')};
 });
 for(const position of [0,1,2])await test(`Grouped create move rejection at ${['first','middle','last'][position]} member and Undo`,['M11','M12','U04'],['Actual partial successful prefix only','Existing bookmark IDs remain intact','Undo returns exact original root order and removes only empty group'],async f=>{
  const before=await rootIds();await page.evaluate(id=>{const native=chrome.bookmarks.move.bind(chrome.bookmarks);window.__nativeMove=native;window.__moveCalls=[];chrome.bookmarks.move=async(node,destination)=>{window.__moveCalls.push({id:node,...destination});if(node===id)throw Error('Injected grouped-write refusal');return native(node,destination);};},f.links[position]);
  await grouped(f.links.slice(0,3));await poll(async()=>(await notices()).some(n=>n.includes('Could not move all items')),'partial group error');
  const folder=(await children('2')).find(n=>n.title==='3 links');assert(folder);assert.deepEqual((await children(folder.id)).map(n=>n.id),f.links.slice(0,position));
  assert.deepEqual(new Set((await nodes(f.links)).map(n=>n.id)),new Set(f.links));
  await page.evaluate(()=>{chrome.bookmarks.move=window.__nativeMove;});await undo();await poll(async()=>JSON.stringify(await rootIds())===JSON.stringify(before),'group Undo exact original order');
  return {failurePosition:position,successfulPrefix:position,originalIds:before,undoIds:await rootIds()};
 });
 await test('Grouped Undo refuses middle inverse safely then retries exact original order',['M12','U04','U09'],['Unreturned children retain their folder','No recursive removeTree during Undo','Successful prefix remains; retry restores remaining ordered children'],async f=>{
  const before=await rootIds();await grouped(f.links.slice(0,3));await page.locator('.inline-folder-input').waitFor();await page.keyboard.press('Escape');
  const folder=(await children('2')).find(n=>n.title==='3 links');assert(folder);
  await page.evaluate(id=>{const native=chrome.bookmarks.move.bind(chrome.bookmarks);window.__nativeMove=native;window.__recursiveUndoDeletes=[];const removeTree=chrome.bookmarks.removeTree.bind(chrome.bookmarks);chrome.bookmarks.removeTree=async id=>{window.__recursiveUndoDeletes.push(id);return removeTree(id);};chrome.bookmarks.move=async(node,destination)=>{if(node===id)throw Error('Injected grouped inverse refusal');return native(node,destination);};},f.links[1]);
  await undo();await poll(async()=>(await notices()).some(n=>n.includes('Undo incomplete')),'inverse error');
  assert.deepEqual((await children(folder.id)).map(n=>n.id),f.links.slice(1,3));assert.equal((await nodes([f.links[0]]))[0].parentId,'2');assert.deepEqual(await page.evaluate(()=>window.__recursiveUndoDeletes),[]);
  await page.evaluate(()=>{chrome.bookmarks.move=window.__nativeMove;});await undo();await poll(async()=>JSON.stringify(await rootIds())===JSON.stringify(before),'retried group exact root order');
  assert.deepEqual(await page.evaluate(()=>window.__recursiveUndoDeletes),[]);return {originalIds:before,undoIds:await rootIds()};
 });
 for(const position of [0,1,2])await test(`Deleted batch Undo create rejection at ${['first','middle','last'][position]} member and retry`,['U02','U03','U09'],['No late sibling restored beyond an earlier failure','Preserves unaffected native IDs','Retry recreates each deleted member once in exact original title order'],async f=>{
  const before=await rootTitles();await deleteGroup(f.links.slice(0,3));
  await page.evaluate(title=>{const native=chrome.bookmarks.create.bind(chrome.bookmarks);window.__nativeCreate=native;window.__undoCreateCalls=[];chrome.bookmarks.create=async details=>{window.__undoCreateCalls.push(details.title);if(details.title===title)throw Error('Injected undo create refusal');return native(details);};},`Root ${position}`);
  await undo();await poll(async()=>(await notices()).some(n=>n.includes('undo incomplete')),'failed delete Undo');
  assert.deepEqual(await page.evaluate(()=>window.__undoCreateCalls),Array.from({length:position+1},(_,i)=>`Root ${i}`));
  for(let i=position;i<3;i++)assert(!(await rootTitles()).includes(`Root ${i}`));
  assert((await rootIds()).includes(f.links[3]));await page.evaluate(()=>{chrome.bookmarks.create=window.__nativeCreate;});await undo();
  await poll(async()=>JSON.stringify(await rootTitles())===JSON.stringify(before),'delete Undo retry exact titles');
  const roots=await children('2');for(let i=0;i<3;i++)assert.equal(roots.filter(n=>n.title===`Root ${i}`).length,1);return {failurePosition:position,restoredTitles:await rootTitles(),unaffectedId:f.links[3]};
 });
 await test('Populated subtree deletion Undo restores saved icons on new native IDs',['U02','A12'],['Actual nested children titles/order restore','Root and descendant custom icon mappings remap to recreated IDs','Restored UI uses exact bundled SVG path'],async f=>{
  await worker.evaluate(({a,nested})=>chrome.storage.local.set({folderIcons:{[a]:'cat',[nested]:'rocket'}}),f);await page.reload();await ready(7);
  await menu(f.a);await page.locator('#context-delete').click();await page.locator('#delete-confirm-btn').click();await poll(async()=>!(await rootIds()).includes(f.a),'Alpha subtree removed');await undo();
  await poll(async()=>(await notices()).includes('Restored "Alpha"'),'Alpha complete subtree restored');const alpha=(await children('2')).find(n=>n.title==='Alpha');assert.notEqual(alpha.id,f.a);
  const restored=(await children(alpha.id));assert.deepEqual(restored.map(n=>n.title),['Nested','Alpha direct']);const nested=restored.find(n=>n.title==='Nested');assert.notEqual(nested.id,f.nested);assert.deepEqual((await children(nested.id)).map(n=>n.title),['Inner 0','Inner 1']);
  const mappings=await worker.evaluate(()=>chrome.storage.local.get('folderIcons'));assert.equal(mappings.folderIcons[alpha.id],'cat');assert.equal(mappings.folderIcons[nested.id],'rocket');
  const cat=(await readFile('public/folder-icons/cat.svg','utf8')).match(/<path d="([^"]+)"/)[1];const rocket=(await readFile('public/folder-icons/rocket.svg','utf8')).match(/<path d="([^"]+)"/)[1];
  await poll(async()=>(await row(alpha.id).locator('.list-item-icon').innerHTML()).includes(cat),'restored Alpha Cat SVG');await row(alpha.id).click();await poll(async()=>(await row(nested.id).locator('.list-item-icon').innerHTML()).includes(rocket),'restored Nested Rocket SVG');return {oldIds:[f.a,f.nested],newIds:[alpha.id,nested.id],mappings:mappings.folderIcons};
 });
 await test('Deletion read-tree refusal prevents any recursive destructive write',['C15','U09'],['Failed snapshot preparation reports error','No removeTree starts','All original subtree/native IDs retained'],async f=>{
  const before=await worker.evaluate(()=>chrome.bookmarks.getTree());await page.evaluate(id=>{const read=chrome.bookmarks.getChildren.bind(chrome.bookmarks);window.__deleteWrites=0;const remove=chrome.bookmarks.removeTree.bind(chrome.bookmarks);chrome.bookmarks.getChildren=async node=>{if(node===id)throw Error('Injected subtree read refusal');return read(node);};chrome.bookmarks.removeTree=async node=>{window.__deleteWrites++;return remove(node);};},f.a);
  await menu(f.a);await page.locator('#context-delete').click();await page.locator('#delete-confirm-btn').click();await poll(async()=>(await notices()).some(n=>n.includes('Could not delete bookmark')),'read failure message');
  assert.equal(await page.evaluate(()=>window.__deleteWrites),0);assert.deepEqual(await worker.evaluate(()=>chrome.bookmarks.getTree()),before);await row(f.a).waitFor();return {destructiveWrites:0};
 });
 await test('Missing restore parent reports failed Undo without reparenting surviving data',['U09'],['Original parent deletion is respected','Failed Undo performs no fallback-root creation','Error shown and unaffected root IDs preserved'],async f=>{
  await row(f.a).click();await row(f.direct).waitFor();await menu(f.direct);await page.locator('#context-delete').click();await poll(async()=>!(await children(f.a)).some(n=>n.id===f.direct),'direct link deleted');
  await worker.evaluate(id=>chrome.bookmarks.removeTree(id),f.a);await poll(async()=>page.url()===url,'external ancestor deletion canonical root');const before=await rootIds();await undo();await poll(async()=>(await notices()).some(n=>n.includes('undo incomplete')),'removed-parent undo failure');assert.deepEqual(await rootIds(),before);assert(!(await rootTitles()).includes('Alpha direct'));return {unaffectedIds:before};
 });
 for(const position of [0,1,2])await test(`Import native create rejection at ${['first','middle','last'][position]} member retains prefix`,['I01','I02','I03'],['Actual chooser import stops at refused write','Only successful prefix retained; old IDs untouched','Generic Import failed feedback, no false total success count'],async f=>{
  await row(f.a).click();await row(f.nested).waitFor();const before=(await children(f.a)).map(n=>n.id);
  await page.evaluate(title=>{const native=chrome.bookmarks.create.bind(chrome.bookmarks);window.__importAttempts=[];chrome.bookmarks.create=async details=>{window.__importAttempts.push(details.title);if(details.title===title)throw Error('Injected import refusal');return native(details);};},`Import ${position}`);
  await upload(importHtml());await poll(async()=>(await notices()).includes('Import failed'),'import refused feedback');const after=await children(f.a);assert.deepEqual(after.filter(n=>n.title.startsWith('Import ')).map(n=>n.title),Array.from({length:position},(_,i)=>`Import ${i}`));assert.deepEqual(after.filter(n=>!n.title.startsWith('Import ')).map(n=>n.id),before);assert.deepEqual(await page.evaluate(()=>window.__importAttempts),Array.from({length:position+1},(_,i)=>`Import ${i}`));return {failurePosition:position,retainedPrefix:after.filter(n=>n.title.startsWith('Import ')).map(n=>n.title),destination:f.a};
 });
 await test('Delayed file read captures import destination before native navigation',['I02','I03'],['Alternate folder import uses captured original parent','File input clears value before read','Three successful items counted; new destination unchanged'],async f=>{
  await row(f.a).click();await row(f.nested).waitFor();await page.evaluate(()=>{const native=File.prototype.text;window.__readingImport=false;File.prototype.text=async function(){window.__readingImport=true;await new Promise(r=>setTimeout(r,350));return native.call(this);};});
  await upload(importHtml(),'captured.html');await poll(async()=>await page.evaluate(()=>window.__readingImport),'file read entered');assert.equal(await page.locator('#import-file-input').inputValue(),'');
  await page.locator('.breadcrumb-item[data-folder-id="2"]').click();await row(f.b).click();
  await poll(async()=>(await children(f.a)).filter(n=>n.title.startsWith('Import ')).length===3,'captured Alpha import complete');assert.equal((await children(f.b)).length,0);assert((await notices()).includes('Imported 3 items'));return {capturedParent:f.a,currentParent:f.b};
 });
 await test('Delayed IndexedDB open serves persisted warm favicon without network',['P03','P04'],['Row initially has visible SVG while database pending','Waits delayed DB initialization rather than duplicate fetch','Existing row receives valid cached PNG after open'],async()=>{
  await page.goto('about:blank');const record={domain:'warm-cache.test',dataUrl:pngData,timestamp:Date.now()};await cacheRecords([record]);const node=await worker.evaluate(()=>chrome.bookmarks.create({parentId:'2',title:'Warm DB',url:'https://warm-cache.test/private?q=secret'}));let requests=0;
  faviconHandler=route=>{if(new URL(route.request().url()).pathname.includes('warm-cache.test'))requests++;return route.fulfill({status:404,body:''});};
  await page.addInitScript(()=>{const open=indexedDB.open.bind(indexedDB);indexedDB.open=(...args)=>{const request=open(...args);if(args[0]==='faviconCache')request.addEventListener('success',event=>{event.stopImmediatePropagation();setTimeout(()=>request.onsuccess?.call(request,event),350);});return request;};});
  await page.goto(url);await row(node.id).waitFor();assert.equal(await row(node.id).locator('.list-item-icon svg').count(),1);await poll(()=>validImage(node.id),'delayed cached PNG');assert.equal(requests,0);return {delayMs:350,hostnameRequests:requests};
 });
 await test('Live favicon TTL and corrupt record validation trigger only necessary requests',['P03','P04'],['Seven-day expired record refetched','Malformed timestamp/data record refetched','Fresh persisted record reused without request','All resulting images decoded'],async()=>{
  await page.goto('about:blank');await cacheRecords([{domain:'fresh-ttl.test',dataUrl:pngData,timestamp:Date.now()},{domain:'expired-ttl.test',dataUrl:pngData,timestamp:Date.now()-8*24*60*60*1000},{domain:'corrupt-ttl.test',dataUrl:55,timestamp:'invalid'}]);
  const ids=await worker.evaluate(async()=>{const ids=[];for(const name of ['fresh','expired','corrupt'])ids.push((await chrome.bookmarks.create({parentId:'2',title:`TTL ${name}`,url:`https://${name}-ttl.test/path`})).id);return ids;});const requests=[];
  faviconHandler=route=>{const domain=new URL(route.request().url()).pathname.slice(1);if(domain.endsWith('-ttl.test'))requests.push(domain);return route.fulfill({status:200,contentType:'image/png',body:png});};
  await page.goto(url);for(const id of ids)await poll(()=>validImage(id),'TTL image decoded');assert.deepEqual(requests.toSorted(),['corrupt-ttl.test','expired-ttl.test']);const records=await Promise.all(['fresh','expired','corrupt'].map(name=>cached(name+'-ttl.test')));assert(records.every(v=>v.version===2&&typeof v.record.timestamp==='number'&&v.record.dataUrl===pngData));return {requests,recordVersions:records.map(v=>v.version)};
 });
 await test('Same-origin favicon schema v1 upgrades safely to v2',['P03'],['Version1 cache migrated in same extension origin','Stale v1 record cleared during upgrade','Fresh replacement fetched and persisted'],async()=>{
  await page.goto('about:blank');await cacheRecords([{domain:'upgrade-cache.test',dataUrl:'old-v1-record',timestamp:Date.now()}],1,true);const node=await worker.evaluate(()=>chrome.bookmarks.create({parentId:'2',title:'Upgrade cache',url:'https://upgrade-cache.test/path'}));let requests=0;
  faviconHandler=route=>{if(new URL(route.request().url()).pathname.includes('upgrade-cache.test'))requests++;return route.fulfill({status:200,contentType:'image/png',body:png});};await page.goto(url);await poll(()=>validImage(node.id),'migrated cache valid PNG');const result=await cached('upgrade-cache.test');assert.equal(result.version,2);assert.equal(result.record.dataUrl,pngData);assert.equal(requests,1);return {requests,version:result.version};
 });
 await test('Blocked v1 favicon database falls back immediately and finishes upgrade after release',['P03','P04'],['An older held connection does not block visible bookmarks or icon fetch','Blocked cache uses memory fallback','Version2 opens after the older connection closes'],async()=>{
  await page.goto('about:blank');await cacheRecords([],1,true);
  await worker.evaluate(()=>new Promise((resolve,reject)=>{const request=indexedDB.open('faviconCache',1);request.onsuccess=()=>{globalThis.__heldFaviconDatabase=request.result;resolve();};request.onerror=()=>reject(request.error);}));
  try{
   const node=await worker.evaluate(()=>chrome.bookmarks.create({parentId:'2',title:'Blocked cache',url:'https://blocked-cache.test/path'}));let requests=0;
   faviconHandler=route=>{if(new URL(route.request().url()).pathname.includes('blocked-cache.test'))requests++;return route.fulfill({status:200,contentType:'image/png',body:png});};
   await page.addInitScript(()=>{window.__faviconDbOpened=false;const open=indexedDB.open.bind(indexedDB);indexedDB.open=(...args)=>{const request=open(...args);if(args[0]==='faviconCache')request.addEventListener('success',()=>{window.__faviconDbOpened=true;});return request;};});
   await page.goto(url);await row(node.id).waitFor();await poll(()=>validImage(node.id),'valid PNG while IDB blocked');assert.equal(requests,1);assert.equal(await worker.evaluate(()=>globalThis.__heldFaviconDatabase.version),1);assert.equal(await page.evaluate(()=>window.__faviconDbOpened),false);
   await worker.evaluate(()=>{globalThis.__heldFaviconDatabase.close();globalThis.__heldFaviconDatabase=null;});await poll(async()=>await page.evaluate(()=>window.__faviconDbOpened),'blocked IDB upgrade completed');assert.equal((await cached('blocked-cache.test')).version,2);return {hostnameRequestsWhileBlocked:requests,versionAfterRelease:2};
  }finally{await worker.evaluate(()=>{globalThis.__heldFaviconDatabase?.close();globalThis.__heldFaviconDatabase=null;});}
 });
 await test('Nonimage favicon response retains SVG and sends hostname-only without referrer',['P04','P06'],['Nonimage200 produces themed inline fallback and no persisted record','Favicon request contains hostname only, not bookmark path/query/hash','No Referer header in real captured request'],async()=>{
  const node=await worker.evaluate(()=>chrome.bookmarks.create({parentId:'2',title:'Private bookmark title',url:'https://privacy-fixture.test/private/path?secret=token#sensitive'}));let request;
  faviconHandler=async route=>{if(new URL(route.request().url()).pathname.includes('privacy-fixture.test'))request={url:route.request().url(),headers:await route.request().allHeaders()};return route.fulfill({status:200,contentType:'text/html',body:'<html>not an image</html>'});};
  await page.reload();await row(node.id).waitFor();await poll(async()=>!!request,'captured actual favicon request');await poll(async()=>(await row(node.id).locator('.list-item-icon').innerHTML()).includes('data-favicon-placeholder="icons/bookmark.svg#privacy-fixture.test"'),'nonimage fallback marker');assert.equal(await row(node.id).locator('.list-item-icon svg').count(),1);assert.equal(await row(node.id).locator('.list-item-icon img').count(),0);assert.equal(request.url,'https://a.favicon.im/privacy-fixture.test?larger=true&throw-error-on-404=true');assert.equal(request.headers.referer,undefined);assert.equal((await cached('privacy-fixture.test')).record,undefined);return {requestUrl:request.url,refererPresent:false,persistedRecord:false};
 });
}finally{report.finished=new Date().toISOString();await save('docs/evidence/mutations.json',report);await page?.close().catch(()=>{});await run.context.close();}
if(report.cases.some(c=>c.status==='fail')||report.errors.length)process.exitCode=1;
