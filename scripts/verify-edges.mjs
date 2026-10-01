import { launch, save } from './helium.mjs';
import { readFile, readdir, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const out='output/edges';await mkdir(out,{recursive:true});
const files=(await readdir('.output/chrome-mv3/chunks')).filter(name=>name.endsWith('.js'));
const hashes=Object.fromEntries(await Promise.all(files.map(async name=>[name,createHash('sha256').update(await readFile(`.output/chrome-mv3/chunks/${name}`)).digest('hex')])));
const run=await launch('output/helium-edge-profile',['.output/chrome-mv3']);
const id=run.ids['better bookmarks v3 (local)'];const url=`chrome-extension://${id}/newtab.html`;
const report={started:new Date().toISOString(),browser:run.version,profile:run.profile,extensionId:id,buildJsSha256:hashes,cases:[],errors:[],limitations:[
 'Trusted Playwright/CDP mouse/keyboard and real Chrome tree; not physical OS input.',
 'One scenario delays real Chrome write methods through a wrapper; writes still persist through the original browser API.',
 'Narrow layout verified at360x480; other viewport/font/device combinations remain separate.',
 'Ellipsis checked through real layout overflow and computed styles, not pixel recognition of the ellipsis glyph.'
]};
await run.context.route('https://**/*',route=>route.fulfill({status:404,body:''}));
const page=await run.context.newPage();page.on('pageerror',error=>report.errors.push(error.message));
const row=id=>page.locator(`.list-item[data-item-id="${id}"]`);
const children=parent=>page.evaluate(parent=>chrome.bookmarks.getChildren(parent),parent??'2');
async function poll(check,label,timeout=6000){const start=Date.now();while(Date.now()-start<timeout){if(await check())return;await new Promise(resolve=>setTimeout(resolve,40));}throw Error(`Timed out: ${label}`);}
async function fixture(empty=false){
 await page.setViewportSize({width:1280,height:900});await page.goto(url);
 const f=await page.evaluate(async empty=>{
  for(const item of await chrome.bookmarks.getChildren('2'))await chrome.bookmarks.removeTree(item.id);
  if(empty)return{};
  const folder=await chrome.bookmarks.create({parentId:'2',title:'Folder'});
  await chrome.bookmarks.create({parentId:folder.id,title:'Inside',url:'https://inside.test/'});
  const links=[];for(let index=0;index<3;index++)links.push(await chrome.bookmarks.create({parentId:'2',title:`Edge link ${index}`,url:`https://edge${index}.test/path`}));
  return {folder:folder.id,links:links.map(item=>item.id)};
 },empty);
 await page.reload();await poll(async()=>empty?await page.locator('.empty-state').count()===1:await page.locator('.list-item[data-item-id]').count()===4,'fixture');return f;
}
async function blankMenu(){await page.mouse.click(80,600,{button:'right'});await page.locator('#body-context-menu.active').waitFor();}
async function itemMenu(id){await row(id).click({button:'right'});await page.locator('#context-menu.active').waitFor();}
async function outside(){await page.mouse.click(80,600);}
async function focused(selector){return page.locator(selector).evaluate(element=>element===document.activeElement);}
async function test(name,ids,fn,empty=false){
 if(process.env.BB_EDGES_TESTS&&!new RegExp(process.env.BB_EDGES_TESTS,'i').test(name))return;
 const result={name,ids,status:'pending'};report.cases.push(result);
 try{const f=await fixture(empty);await fn(f);result.status='pass';}
 catch(error){result.status='fail';result.error=String(error);await page.screenshot({path:`${out}/failure-${report.cases.length}.png`,fullPage:true}).catch(()=>{});}
 console.log(`${result.status}: ${name}${result.error?' — '+result.error:''}`);await save(`${out}/results.json`,report);
}
try{
 await test('Empty-root onboarding, Add bookmark/folder and cancel restore exact empty UI',['N03','N04'],async()=>{
  assert.equal(await page.locator('.empty-state-text').innerText(),'To add bookmarks, right-click with your mouse');
  assert.equal(await page.locator('#breadcrumb').isVisible(),false);
  const centered=await page.locator('.empty-state').evaluate(element=>{const rect=element.getBoundingClientRect();return Math.abs(rect.x+rect.width/2-innerWidth/2)<1&&Math.abs(rect.y+rect.height/2-innerHeight/2)<1;});assert(centered);
  const icon=await page.locator('.empty-state-icon').boundingBox();assert.equal(icon.width,24);assert.equal(icon.height,24);
  await blankMenu();await page.locator('#body-context-add').click();await page.locator('.inline-bookmark-url').waitFor();
  assert(await focused('.inline-bookmark-url'));assert.equal(await page.locator('.empty-state').count(),0);
  await poll(async()=>page.locator('#breadcrumb').innerText().then(text=>text==='0 bookmarks'),'inline empty breadcrumb');
  await page.locator('.inline-bookmark-url').fill('cancel.test');await page.keyboard.press('Escape');
  await page.locator('.empty-state').waitFor();assert.equal((await children()).length,0);assert.equal(await page.locator('#breadcrumb').isVisible(),false);
  await blankMenu();await page.locator('#body-context-add-folder').click();await page.locator('.inline-folder-input').fill('Canceled');await page.keyboard.press('Escape');
  await page.locator('.empty-state').waitFor();assert.equal((await children()).length,0);assert.equal(await page.locator('#breadcrumb').isVisible(),false);
 },true);
 await test('Folder creation trims Enter/blur names and whitespace creates nothing',['C03','C02'],async()=>{
  await blankMenu();await page.locator('#body-context-add-folder').click();await page.locator('.inline-folder-input').fill('  Enter folder  ');await page.keyboard.press('Enter');
  await poll(async()=>(await children()).filter(item=>item.title==='Enter folder').length===1,'trim Enter folder');
  await blankMenu();await page.locator('#body-context-add-folder').click();await page.locator('.inline-folder-input').fill('  Blur folder  ');await outside();
  await poll(async()=>(await children()).filter(item=>item.title==='Blur folder').length===1,'trim blur folder');
  const before=(await children()).map(item=>item.id);
  await blankMenu();await page.locator('#body-context-add-folder').click();await page.locator('.inline-folder-input').fill('   ');await page.keyboard.press('Enter');
  await poll(async()=>page.locator('.inline-folder-input').count().then(count=>count===0),'blank folder canceled');assert.deepEqual((await children()).map(item=>item.id),before);
 });
 await test('Current breadcrumb rename Enter/blur/Escape and noneditable root',['N06','C05'],async f=>{
  await row(f.folder).click();await page.locator('.breadcrumb-current[data-folder-id="'+f.folder+'"]').click();await page.locator('.breadcrumb-edit-input').waitFor();
  assert(await focused('.breadcrumb-edit-input'));assert(await page.locator('.breadcrumb-edit-input').evaluate(input=>input.selectionStart===0&&input.selectionEnd===input.value.length));
  await page.locator('.breadcrumb-edit-input').fill('  Enter breadcrumb  ');await page.keyboard.press('Enter');
  await poll(async()=>(await children()).find(item=>item.id===f.folder)?.title==='Enter breadcrumb','breadcrumb Enter rename');
  await page.locator('.breadcrumb-current').click();await page.locator('.breadcrumb-edit-input').fill('  Blur breadcrumb  ');await outside();
  await poll(async()=>(await children()).find(item=>item.id===f.folder)?.title==='Blur breadcrumb','breadcrumb blur rename');
  await page.locator('.breadcrumb-current').click();await page.locator('.breadcrumb-edit-input').fill('Canceled breadcrumb');await page.keyboard.press('Escape');
  await page.locator('.breadcrumb-current').waitFor();assert.equal((await children()).find(item=>item.id===f.folder).title,'Blur breadcrumb');assert(page.url().endsWith(`#folder/${f.folder}`));
  await page.locator('.breadcrumb-item[data-folder-id="2"]').click();await page.locator('.breadcrumb-current[data-folder-id="2"]').click();assert.equal(await page.locator('.breadcrumb-edit-input').count(),0);
 });
 await test('Bookmark ShiftTab cycles edit fields without save and outside blur commits',['C04','C06','K14'],async f=>{
  await itemMenu(f.links[0]);await page.locator('#context-edit').click();assert(await focused('.inline-bookmark-title'));
  await page.locator('.inline-bookmark-title').fill('Blur edited title');await page.keyboard.press('Shift+Tab');assert(await focused('.inline-bookmark-url'));
  await page.locator('.inline-bookmark-url').fill('https://edited-edge.test/path');await page.keyboard.press('Shift+Tab');assert(await focused('.inline-bookmark-title'));
  assert.equal((await children()).find(item=>item.id===f.links[0]).title,'Edge link 0');
  await page.keyboard.press('Tab');assert(await focused('.inline-bookmark-url'));await outside();
  await poll(async()=>(await children()).find(item=>item.id===f.links[0])?.title==='Blur edited title','blur edit committed');
  await row(f.links[0]).waitFor();assert.equal(await row(f.links[0]).getAttribute('href'),'https://edited-edge.test/path');assert.equal(await page.locator('.inline-bookmark-item').count(),0);
 });
 await test('Delayed double Enter plus blur performs exactly one create and one update',['C06'],async f=>{
  await page.evaluate(()=>{window.__realEdgeCreate=chrome.bookmarks.create.bind(chrome.bookmarks);window.__edgeCreateCount=0;chrome.bookmarks.create=async(...args)=>{window.__edgeCreateCount++;await new Promise(resolve=>setTimeout(resolve,260));return window.__realEdgeCreate(...args);};});
  try{
   await blankMenu();await page.locator('#body-context-add').click();await page.locator('.inline-bookmark-url').fill('https://single-edge.test/');await page.locator('.inline-bookmark-title').fill('Single delayed create');
   await page.keyboard.press('Enter');await page.keyboard.press('Enter');await outside();
   await poll(async()=>(await children()).filter(item=>item.title==='Single delayed create').length===1,'single create after delay');await page.waitForTimeout(100);
   assert.equal(await page.evaluate(()=>window.__edgeCreateCount),1);
  }finally{await page.evaluate(()=>{chrome.bookmarks.create=window.__realEdgeCreate;delete window.__realEdgeCreate;});}
  await page.evaluate(()=>{window.__realEdgeUpdate=chrome.bookmarks.update.bind(chrome.bookmarks);window.__edgeUpdateCount=0;chrome.bookmarks.update=async(...args)=>{window.__edgeUpdateCount++;await new Promise(resolve=>setTimeout(resolve,260));return window.__realEdgeUpdate(...args);};});
  try{
   await itemMenu(f.links[0]);await page.locator('#context-edit').click();await page.locator('.inline-bookmark-title').fill('Single delayed update');
   await page.keyboard.press('Enter');await page.keyboard.press('Enter');await outside();
   await poll(async()=>(await children()).find(item=>item.id===f.links[0])?.title==='Single delayed update','single update after delay');await page.waitForTimeout(100);
   assert.equal(await page.evaluate(()=>window.__edgeUpdateCount),1);assert.equal((await children()).filter(item=>item.id===f.links[0]).length,1);
  }finally{await page.evaluate(()=>{chrome.bookmarks.update=window.__realEdgeUpdate;delete window.__realEdgeUpdate;});}
 });
 await test('Long Unicode and special title/URL remain safe literal data with ellipsis',['V03'],async()=>{
  const title=('東京 Café Україна &<>"\' <img src=x onerror="window.__edgeExecuted=1"> ').repeat(6);
  const raw='https://www.edge-safe.test/%E6%9D%B1%E4%BA%AC/path?x=%3Csvg%3E&quote=%22%27&tag=%26&z=end';
  await page.evaluate(()=>{window.__edgeExecuted=0;});
  const saved=await page.evaluate(({title,url})=>chrome.bookmarks.create({parentId:'2',title,url}),{title,url:raw});await row(saved.id).waitFor();
  assert.equal(await row(saved.id).locator('.list-item-title').textContent(),title);assert.equal(await row(saved.id).getAttribute('href'),saved.url);
  assert.equal(await row(saved.id).locator('.list-item-title img,.list-item-title script,.list-item-title svg').count(),0);assert.equal(await page.evaluate(()=>window.__edgeExecuted),0);
  assert(await row(saved.id).locator('.list-item-title').evaluate(element=>getComputedStyle(element).textOverflow==='ellipsis'&&element.scrollWidth>element.clientWidth));
  const parsed=new URL(saved.url);const expected=parsed.host.replace(/^www\./i,'')+parsed.pathname.replace(/\/$/,'')+parsed.search+parsed.hash;
  assert.equal(await row(saved.id).locator('.list-item-url').textContent(),expected);assert.equal((await children()).find(item=>item.id===saved.id).url,saved.url);
 });
 await test('Narrow360px long-label scroll keeps More and edge menus usable',['V05'],async()=>{
  const last=await page.evaluate(async()=>{let last;for(let index=0;index<40;index++)last=await chrome.bookmarks.create({parentId:'2',title:`Long narrow label ${index} `+'漢字 '.repeat(20),url:`https://narrow.test/${index}`});return last.id;});
  await page.setViewportSize({width:360,height:480});await page.reload();await row(last).waitFor();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('#more-toggle').click();await page.waitForTimeout(220);
  const controls=page.locator('.more-actions .more-button:visible');assert.equal(await controls.count(),4);
  assert(await controls.evaluateAll(elements=>elements.every(element=>{const rect=element.getBoundingClientRect();return rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight&&rect.width>0&&rect.height>0;})));
  await page.keyboard.press('Escape');await page.mouse.wheel(0,3000);await poll(async()=>page.evaluate(()=>scrollY>0),'native scroll');await row(last).scrollIntoViewIfNeeded();
  const bounds=await row(last).boundingBox();assert(bounds.y>=0&&bounds.y+bounds.height<=480);
  assert(await row(last).locator('.list-item-title').evaluate(element=>element.scrollWidth>element.clientWidth&&getComputedStyle(element).textOverflow==='ellipsis'));
  const point={x:bounds.x+bounds.width-8,y:bounds.y+bounds.height/2};
  assert(await page.evaluate(({x,y,id})=>document.elementFromPoint(x,y)?.closest('.list-item')?.getAttribute('data-item-id')===id,{...point,id:last}),'right-edge center must hit the row, not its rounded outside corner');
  await page.mouse.click(point.x,point.y,{button:'right'});await page.locator('#context-menu.active').waitFor();
  assert(await page.locator('#context-menu').evaluate(menu=>{const rect=menu.getBoundingClientRect();return rect.left>=0&&rect.top>=0&&rect.right<=innerWidth&&rect.bottom<=innerHeight;}));
  await page.locator('#context-edit').click();await page.locator('.inline-bookmark-title').waitFor();assert(await focused('.inline-bookmark-title'));await page.keyboard.press('Escape');
  await page.screenshot({path:`${out}/narrow-scroll.png`,fullPage:true});
 });
 await test('Secondary URL responds to native hover, keyboard focus and URL search match',['V04'],async f=>{
  await page.mouse.move(80,600);await poll(async()=>row(f.links[0]).locator('.list-item-url').evaluate(element=>getComputedStyle(element).opacity==='0'),'initial URL hidden');
  await row(f.links[0]).hover();await poll(async()=>row(f.links[0]).locator('.list-item-url').evaluate(element=>getComputedStyle(element).opacity==='1'),'hover URL shown');
  await page.mouse.move(80,600);await poll(async()=>row(f.links[0]).locator('.list-item-url').evaluate(element=>getComputedStyle(element).opacity==='0'),'hover exit hides URL');
  await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');assert(await row(f.links[0]).evaluate(element=>element.classList.contains('keyboard-focused')));
  await poll(async()=>row(f.links[0]).locator('.list-item-url').evaluate(element=>getComputedStyle(element).opacity==='1'),'keyboard URL shown');
  await page.keyboard.press('Escape');await poll(async()=>row(f.links[0]).locator('.list-item-url').evaluate(element=>getComputedStyle(element).opacity==='0'),'root focus reset hides URL');
  await page.keyboard.type('edge0.test');await row(f.links[0]).waitFor();assert(await row(f.links[0]).evaluate(element=>element.classList.contains('search-url-match')));
  await poll(async()=>row(f.links[0]).locator('.list-item-url').evaluate(element=>getComputedStyle(element).opacity==='1'),'URL-only search match shows URL');
 });
 report.finished=new Date().toISOString();
}finally{await save(`${out}/results.json`,report);await run.context.close();}
assert.equal(report.errors.length,0,'Unexpected page errors');if(report.cases.some(item=>item.status!=='pass'))process.exitCode=1;
