import {launch,save} from './helium.mjs';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const run=await launch('output/helium-supplemental-profile',['.output/chrome-mv3']);
const id=run.ids['better bookmarks v3 (local)'];
const url=`chrome-extension://${id}/newtab.html`;
const jsFiles=(await readdir('.output/chrome-mv3/chunks')).filter(name=>name.endsWith('.js'));
const buildJsSha256={};for(const name of jsFiles)buildJsSha256[name]=createHash('sha256').update(await readFile('.output/chrome-mv3/chunks/'+name)).digest('hex');
const report={started:new Date().toISOString(),browser:run.version,profile:run.profile,extensionId:id,
 buildJsSha256,cases:[],errors:[],limitations:['Clipboard paste uses a synthetic ClipboardEvent with controlled data; business result is verified through real Chrome bookmarks. This does not prove OS clipboard access.']};
let page=await run.context.newPage();
run.context.on('page',p=>p.on('pageerror',e=>report.errors.push(e.message)));
page.on('pageerror',e=>report.errors.push(e.message));
await run.context.route('https://**/*',r=>r.fulfill({status:404,body:''}));
const row=(p,id)=>p.locator(`.list-item[data-item-id="${id}"]`);
const expectedIcons={};
for(const name of ['cat','rocket']){
 const source=await readFile(`public/folder-icons/${name}.svg`,'utf8');
 const viewBox=source.match(/\bviewBox="([^"]+)"/)?.[1];
 const paths=[...source.matchAll(/<path\b[^>]*\bd="([^"]+)"/g)].map(match=>match[1]);
 assert(viewBox&&paths.length,`Bundled ${name} icon has a viewBox and paths`);
 expectedIcons[name]={viewBox,paths};
}
async function iconMatches(p,id,name){
 const actual=await row(p,id).locator('.list-item-icon').evaluate(icon=>{
  const svg=icon.querySelector('svg');
  return svg?{viewBox:svg.getAttribute('viewBox'),paths:[...svg.querySelectorAll('path')].map(path=>path.getAttribute('d'))}:null;
 });
 const expected=expectedIcons[name];
 return actual?.viewBox===expected.viewBox&&JSON.stringify(actual.paths)===JSON.stringify(expected.paths);
}
async function poll(check,label,timeout=6000){let start=Date.now();while(Date.now()-start<timeout){if(await check())return;await new Promise(r=>setTimeout(r,40));}throw Error('Timed out: '+label);}
async function fixture(){
 for(const p of run.context.pages())if(p!==page)await p.close();
 await page.goto(url);
 const f=await page.evaluate(async()=>{
  for(const n of await chrome.bookmarks.getChildren('2'))await chrome.bookmarks.removeTree(n.id);
  await chrome.storage.local.clear();
  const a=await chrome.bookmarks.create({parentId:'2',title:'Alpha'}),b=await chrome.bookmarks.create({parentId:'2',title:'Beta'});
  const nested=await chrome.bookmarks.create({parentId:a.id,title:'Nested destination'});
  const root=[],alinks=[],blinks=[];
  for(let i=0;i<3;i++){root.push(await chrome.bookmarks.create({parentId:'2',title:`Root ${i}`,url:`https://root.test/${i}`}));alinks.push(await chrome.bookmarks.create({parentId:a.id,title:`Alpha link ${i}`,url:`https://alpha.test/${i}`}));}
  for(let i=0;i<2;i++)blinks.push(await chrome.bookmarks.create({parentId:nested.id,title:`Nested link ${i}`,url:`https://nested.test/${i}`}));
  return {a:a.id,b:b.id,nested:nested.id,root:root.map(n=>n.id),alinks:alinks.map(n=>n.id),blinks:blinks.map(n=>n.id)};
 });
 await page.reload();await row(page,f.root[2]).waitFor();return f;
}
async function childIds(parent){return page.evaluate(async parent=>(await chrome.bookmarks.getChildren(parent)).map(n=>n.id),parent);}
async function test(name,ids,fn,input='Trusted mouse/keyboard with real Chrome API, controlled fault/delay injection'){
 const c={name,ids,input,status:'pending'};report.cases.push(c);
 try{const f=await fixture();await fn(f);c.status='pass';}
 catch(error){c.status='fail';c.error=String(error);await page.screenshot({path:`output/supplemental-${report.cases.length}-failed.png`}).catch(()=>{});}
 console.log(c.status+': '+name+(c.error?' — '+c.error:''));await save('output/supplemental.json',report);
}
async function iconPicker(p,folder,query){
 await row(p,folder).click({button:'right'});await p.locator('#context-menu.active').waitFor();await p.locator('#context-change-icon').click();await p.locator('.folder-icon-search').fill(query);await p.locator(`.folder-icon-option[data-icon-name="${query}"]`).waitFor();
}
try{
 await test('Two manager tabs serialize concurrent icon saves and observe theme/title updates',['A13','P02','S18'],async f=>{
  const second=await run.context.newPage();await second.goto(url);await row(second,f.b).waitFor();
  for(const p of[page,second])await p.evaluate(()=>{
   const original=chrome.storage.local.get.bind(chrome.storage.local);
   chrome.storage.local.get=async(...args)=>{const result=await original(...args);if(args[0]==='folderIcons')await new Promise(r=>setTimeout(r,180));return result;};
  });
  await iconPicker(page,f.a,'cat');await iconPicker(second,f.b,'rocket');
  await Promise.all([page.locator('.folder-icon-option[data-icon-name="cat"]').click(),second.locator('.folder-icon-option[data-icon-name="rocket"]').click()]);
  await poll(async()=>{const v=await page.evaluate(()=>chrome.storage.local.get('folderIcons'));return v.folderIcons?.[f.a]==='cat'&&v.folderIcons?.[f.b]==='rocket';},'both concurrent icon mappings');
  for(const p of[page,second]){
   await poll(async()=>await iconMatches(p,f.a,'cat')&&await iconMatches(p,f.b,'rocket'),'both pages show exact bundled cat/rocket SVG geometry');
  }
  await page.evaluate(()=>chrome.storage.local.set({theme:'blue'}));
  await poll(async()=>await second.locator('body').getAttribute('data-theme')==='blue','second page observes theme');
  await second.evaluate(async id=>chrome.bookmarks.update(id,{title:'Externally updated root'}),f.root[0]);
  await poll(async()=>await row(page,f.root[0]).locator('.list-item-title').innerText()==='Externally updated root','first page observes second bookmark write');
  await second.close();
 });
 await test('Partial bulk delete leaves failed row visible and Undo restores only deleted member',['C14','U03','P02'],async f=>{
  await row(page,f.root[0]).click({modifiers:['Shift']});await row(page,f.root[1]).click({modifiers:['Shift']});
  await page.evaluate(id=>{const original=chrome.bookmarks.remove.bind(chrome.bookmarks);window.__removeOriginal=original;chrome.bookmarks.remove=async idToRemove=>{if(idToRemove===id)throw Error('Injected denied delete');return original(idToRemove);};},f.root[1]);
  await row(page,f.root[0]).click({button:'right'});await page.locator('#context-delete').click();await page.locator('#delete-confirm-btn').click();
  await poll(async()=>!(await childIds('2')).includes(f.root[0]),'successful member deleted');await row(page,f.root[1]).waitFor();
  await poll(async()=>await row(page,f.root[1]).evaluate(el=>!el.classList.contains('is-deleting')&&getComputedStyle(el).opacity==='1'&&el.getBoundingClientRect().height===40),'failed member visible at full height');
  assert((await childIds('2')).includes(f.root[1]));
  await page.evaluate(()=>{chrome.bookmarks.remove=window.__removeOriginal;});await page.keyboard.press('Meta+z');
  await poll(async()=>{const items=await page.evaluate(()=>chrome.bookmarks.getChildren('2'));return items.filter(n=>n.title==='Root 0').length===1;},'deleted member restored once');
  const children=await page.evaluate(()=>chrome.bookmarks.getChildren('2'));assert.equal(children.filter(n=>n.title==='Root 1').length,1);assert(children.some(n=>n.id===f.root[1]));
 });
 await test('External removal of an ancestor restores root path and allows creation',['N08','P02'],async f=>{
  await row(page,f.a).click();await row(page,f.nested).click();await row(page,f.blinks[0]).waitFor();
  await page.evaluate(id=>chrome.bookmarks.removeTree(id),f.a);
  await poll(async()=>await page.evaluate(()=>location.hash===''),'canonical root URL');await row(page,f.b).waitFor();
  assert.equal(await page.locator('.breadcrumb-current').getAttribute('data-folder-id'),'2');
  await page.mouse.click(80,600,{button:'right'});await page.locator('#body-context-add').click();
  await page.locator('.inline-bookmark-url').fill('root-after-removal.test');await page.locator('.inline-bookmark-title').fill('Created in valid root');await page.keyboard.press('Enter');
  await poll(async()=>(await page.evaluate(()=>chrome.bookmarks.getChildren('2'))).some(n=>n.title==='Created in valid root'),'root creation works');
 });
 await test('Delayed keyboard reorder with repeated key and navigation preserves original parent',['K07','K08','P02'],async f=>{
  await row(page,f.a).click();await row(page,f.alinks[2]).waitFor();const originalTarget=await childIds(f.nested);
  await page.evaluate(()=>{const original=chrome.bookmarks.move.bind(chrome.bookmarks);window.__moves=[];chrome.bookmarks.move=async(id,destination)=>{window.__moves.push({id,parentId:destination.parentId,index:destination.index});await new Promise(r=>setTimeout(r,320));return original(id,destination);};});
  await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');
  assert(await row(page,f.alinks[0]).evaluate(el=>el.classList.contains('keyboard-focused')));
  await page.keyboard.press('Alt+ArrowDown');await poll(async()=>await page.evaluate(()=>window.__moves.length>0),'first reorder entered save');
  await page.keyboard.press('Alt+ArrowDown');await row(page,f.nested).click();await row(page,f.blinks[0]).waitFor();
  await page.waitForTimeout(800);
  const moves=await page.evaluate(()=>window.__moves);assert(moves.length>0);assert(moves.every(n=>n.parentId===f.a));
  assert.deepEqual(await childIds(f.nested),originalTarget);assert.equal(await page.locator('.breadcrumb-current').getAttribute('data-folder-id'),f.nested);
  const source=await childIds(f.a);assert.deepEqual(new Set(source),new Set([f.nested,...f.alinks]));
 });
 await test('Controlled delayed paste keeps captured folder after navigation',['C08','C09'],async f=>{
  await row(page,f.a).click();await row(page,f.alinks[0]).waitFor();
  await page.evaluate(()=>{const original=window.fetch;window.__pasteStarted=false;window.fetch=async(...args)=>{if(String(args[0]).includes('captured-paste.test')){window.__pasteStarted=true;await new Promise(r=>setTimeout(r,350));return new Response('<title>Captured paste title</title>',{status:200,headers:{'Content-Type':'text/html'}});}return original(...args);};
   const data=new DataTransfer();data.setData('text/plain','https://captured-paste.test/path');document.body.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));});
  await poll(async()=>await page.evaluate(()=>window.__pasteStarted),'controlled title request');
  await row(page,f.nested).click();await row(page,f.blinks[0]).waitFor();
  await poll(async()=>(await page.evaluate(id=>chrome.bookmarks.getChildren(id),f.a)).some(n=>n.url==='https://captured-paste.test/path'),'paste created in captured source folder');
  const target=await page.evaluate(id=>chrome.bookmarks.getChildren(id),f.nested);assert(!target.some(n=>n.url==='https://captured-paste.test/path'));
  assert.equal(await page.locator('.breadcrumb-current').getAttribute('data-folder-id'),f.nested);
 },'Synthetic ClipboardEvent with controlled text/title response; native navigation; real persisted Chrome bookmark assertions');
}finally{report.finished=new Date().toISOString();await save('output/supplemental.json',report);await run.context.close();}
if(report.cases.some(c=>c.status==='fail')||report.errors.length)process.exitCode=1;
