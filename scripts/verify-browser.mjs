import { launch, save, extensionId as unpackedId } from './helium.mjs';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const legacyRun=process.env.BB_BROWSER_VERSION==='legacy';
const out = resolve(legacyRun?'output/browser-agent/legacy':'output/browser-agent');
await mkdir(out, { recursive: true });
// Unpacked extension IDs follow the folder path, so compute them instead of hardcoding.
const extensionId = unpackedId(legacyRun?'reference/legacy':'.output/chrome-mv3');
const legacyId = unpackedId('reference/legacy');
const profile=process.env.BB_BROWSER_PROFILE ?? (legacyRun?'output/helium-agent-legacy-profile':'output/helium-agent-profile');
let browser = await launch(profile);
let page;
let contextClosed=false;
const buildHtml=await readFile(legacyRun?'reference/legacy/newtab.html':'.output/chrome-mv3/newtab.html');
const builtScripts = legacyRun ? ['reference/legacy/main.js'] : (await readdir('.output/chrome-mv3', {recursive:true})).filter(name=>name.endsWith('.js')).map(name=>`.output/chrome-mv3/${name}`);
const buildScriptSha256 = Object.fromEntries(await Promise.all(builtScripts.map(async file=>[file,createHash('sha256').update(await readFile(file)).digest('hex')])));
const report = { buildScriptSha256, buildHtmlSha256:createHash('sha256').update(buildHtml).digest('hex'), started: new Date().toISOString(), browser: browser.version, profile: browser.profile,
  extensionId, legacyId, input: 'Trusted browser mouse/keyboard input through Playwright/CDP in headed Helium; no synthetic DOM drag events',
  tests: [], errors: [], limitations: [] };

async function attach() {
  contextClosed=false;
  await browser.context.route('https://**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'a.favicon.im') return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: 'text/html', body: '<title>Test website</title><p>Isolated test page</p>' });
  });
  page = await browser.context.newPage();
  page.on('pageerror', error => report.errors.push(String(error)));
  browser.context.on('close',()=>{contextClosed=true;console.log('Helium isolated context closed at '+new Date().toISOString());});
  await page.goto(`chrome-extension://${extensionId}/newtab.html`);
  await page.waitForFunction(() => getComputedStyle(document.body).visibility === 'visible');
}
async function poll(check, description, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 40)); }
  throw Error(`Timed out: ${description}`);
}
async function reset() {
  for(const other of browser.context.pages())if(other!==page)await other.close();
  const fixture = await page.evaluate(async () => {
    for (const item of await chrome.bookmarks.getChildren('2')) await chrome.bookmarks.removeTree(item.id);
    const folders = [];
    for (const title of ['Empty', 'Work', 'Personal']) folders.push(await chrome.bookmarks.create({ parentId: '2', title }));
    const nested = await chrome.bookmarks.create({ parentId: folders[1].id, title: 'Nested' });
    await chrome.bookmarks.create({ parentId: nested.id, title: 'Nested link', url: 'https://nested.test' });
    for (let i = 0; i < 2; i++) await chrome.bookmarks.create({ parentId: folders[1].id, title: `Work link ${i}`, url: `https://work.test/${i}` });
    const links = [];
    for (let i = 0; i < 5; i++) links.push(await chrome.bookmarks.create({ parentId: '2', title: `Root link ${i}`, url: `https://root.test/${i}` }));
    return { folders: folders.map(item => item.id), nested: nested.id, links: links.map(item => item.id) };
  });
  await page.goto(`chrome-extension://${extensionId}/newtab.html`);
  await poll(async () => await page.locator('.list-item[data-item-id]').count() === 8, 'fixture rows');
  await page.waitForTimeout(80);
  return fixture;
}
const row = id => page.locator(`.list-item[data-item-id="${id}"]`);
async function tree(parent = '2') { return page.evaluate(parent => chrome.bookmarks.getChildren(parent), parent); }
async function undo() { await page.keyboard.press('Meta+z'); await page.waitForTimeout(250); }
async function bodyMenu() { await page.mouse.click(80, 600, { button: 'right' }); await page.locator('#body-context-menu.active').waitFor(); }
async function itemMenu(id) { await row(id).click({ button: 'right' }); await page.locator('#context-menu.active').waitFor(); }
async function screenshot(name) { await page.screenshot({ path: `${out}/${name}.png`, fullPage: true }); }
async function folderIconMatches(id,name) {
  const html=await row(id).locator('.list-item-icon').innerHTML();
  const path=(await readFile(`public/folder-icons/${name}.svg`,'utf8')).match(/<path d="([^"]+)"/)?.[1];
  return !!path&&html.includes(path);
}

async function test(name, ids, fn) {
  if(process.env.BB_BROWSER_TESTS&&!new RegExp(process.env.BB_BROWSER_TESTS,'i').test(name))return;
  const record = { name, ids, status: 'pending' };
  report.tests.push(record);
  if(contextClosed){record.status='blocked';record.error='Isolated Helium context closed during an earlier scenario';return;}
  try { const fixture = await reset(); await fn(fixture); record.status = 'pass'; }
  catch (error) { record.status = contextClosed?'blocked':'fail'; record.error = String(error); await screenshot(`failure-${report.tests.length}`).catch(() => {}); }
  console.log(`${record.status}: ${name}${record.error ? ` — ${record.error}` : ''}`);
  await save(`${out}/results.json`, report);
}

try {
  await attach();
  await test('Root scope, sections, count and empty nested folder', ['N02','N03','N05'], async f => {
    assert.equal(await page.locator('#breadcrumb').innerText(), '8 bookmarks');
    assert.equal(await page.locator('.list-section').count(), 2);
    assert.equal(await row(f.folders[1]).locator('.list-item-meta').innerText(), '1 ⋅ 3');
    await row(f.folders[0]).click();
    await poll(async () => await page.locator('.list-item').count() === 0, 'empty folder');
    assert.equal(await page.locator('.empty-state').count(), 0);
    await poll(async()=>page.locator('#breadcrumb').innerText().then(text=>text.includes('Empty')),'empty nested breadcrumb');
    assert(await page.locator('#breadcrumb').isVisible());
  });
  await test('Create bookmark through blank-space menu and Undo', ['C01','C02','U01'], async () => {
    await bodyMenu(); await page.locator('#body-context-add').click();
    await page.locator('.inline-bookmark-url').fill('created.test/path');
    await page.locator('.inline-bookmark-title').fill('Created & <literal>');
    await page.locator('.inline-bookmark-title').press('Enter');
    await poll(async () => (await tree()).some(item => item.title === 'Created & <literal>'), 'created bookmark');
    const created = (await tree()).find(item => item.title === 'Created & <literal>');
    assert.equal(created.url, 'https://created.test/path');
    await row(created.id).waitFor();
    // Off-screen rows skip rendering (content-visibility), and innerText reads
    // rendered text. Bring the new row into view, as a person would see it.
    await row(created.id).scrollIntoViewIfNeeded();
    assert.equal(await row(created.id).locator('.list-item-title').innerText(),'Created & <literal>');
    assert.equal(await row(created.id).getAttribute('href'),created.url);
    assert.equal(await row(created.id).getAttribute('data-type'),'link');
    await undo(); assert(!(await tree()).some(item => item.id === created.id));
  });
  await test('Create folder cancel/commit and inline rename Undo', ['C03','C05','U01'], async f => {
    await bodyMenu(); await page.locator('#body-context-add-folder').click();
    await page.locator('.inline-folder-input').fill('Canceled'); await page.keyboard.press('Escape');
    assert(!(await tree()).some(item => item.title === 'Canceled'));
    await itemMenu(f.folders[0]); await page.locator('#context-edit').click();
    await page.locator('.inline-folder-input').fill('Renamed'); await page.keyboard.press('Enter');
    await poll(async () => (await tree()).find(item => item.id === f.folders[0])?.title === 'Renamed', 'renamed folder');
    await undo(); assert.equal((await tree()).find(item => item.id === f.folders[0]).title, 'Empty');
  });
  await test('Bookmark edit Name focus, Tab cycle, Escape and Undo', ['C04','C06','K14','U01'], async f => {
    await itemMenu(f.links[0]); await page.locator('#context-edit').click();
    assert(await page.locator('.inline-bookmark-title').evaluate(element => element === document.activeElement));
    await page.keyboard.press('Tab'); assert(await page.locator('.inline-bookmark-url').evaluate(element => element === document.activeElement));
    await page.keyboard.press('Escape');
    assert.equal((await tree()).find(item => item.id === f.links[0]).title, 'Root link 0');
    await itemMenu(f.links[0]); await page.locator('#context-edit').click();
    await page.locator('.inline-bookmark-title').fill('Edited'); await page.keyboard.press('Enter');
    await poll(async () => (await tree()).find(item => item.id === f.links[0])?.title === 'Edited', 'edited link');
    await undo(); assert.equal((await tree()).find(item => item.id === f.links[0]).title, 'Root link 0');
  });
  await test('Delete link and populated folder confirmation with Undo', ['C10','C11','C13','U02'], async f => {
    await itemMenu(f.links[0]); await page.locator('#context-delete').click();
    await poll(async () => !(await tree()).some(item => item.id === f.links[0]), 'link deleted');
    await undo(); assert.equal((await tree()).filter(item => item.title === 'Root link 0').length, 1);
    await itemMenu(f.folders[1]); await page.locator('#context-delete').click();
    assert.equal(await page.locator('#delete-modal-description').innerText(), '3 bookmarks will be deleted');
    await page.keyboard.press('Escape'); assert((await tree()).some(item => item.id === f.folders[1]));
    await itemMenu(f.folders[1]); await page.locator('#context-delete').click(); await page.locator('#delete-confirm-btn').click();
    await poll(async () => !(await tree()).some(item => item.id === f.folders[1]), 'folder deleted');
    await undo(); const restored = (await tree()).find(item => item.title === 'Work');
    assert(restored); assert.equal((await tree(restored.id)).length, 3);
  });
  await test('Shift selection, range contraction, keyboard reorder and Undo', ['M01','M02','K07','K08','U04'], async f => {
    await row(f.links[1]).click({ modifiers: ['Shift'] });
    await page.keyboard.press('Shift+ArrowDown');
    assert.equal(await page.locator('.list-item.selected').count(), 2);
    await page.keyboard.press('Shift+ArrowDown'); await page.keyboard.press('Shift+ArrowUp');
    assert.equal(await page.locator('.list-item.selected').count(), 2);
    const initial = (await tree()).map(item => item.id);
    await page.keyboard.press('Alt+ArrowUp');
    await poll(async () => (await tree()).map(item => item.id).join() !== initial.join(), 'keyboard reordered');
    assert.equal(await page.locator('.list-item.selected').count(), 2);
    await undo(); assert.deepEqual((await tree()).map(item => item.id), initial);
  });
  await test('Selected links create folder, inline rename and single Undo', ['M11','U04'], async f => {
    await row(f.links[0]).click({ modifiers: ['Shift'] }); await row(f.links[1]).click({ modifiers: ['Shift'] });
    await itemMenu(f.links[0]); await page.locator('#context-create-folder').click();
    await page.locator('.inline-folder-input').waitFor(); await page.locator('.inline-folder-input').fill('Grouped'); await page.keyboard.press('Enter');
    await poll(async () => (await tree()).some(item => item.title === 'Grouped'), 'grouped folder');
    const folder = (await tree()).find(item => item.title === 'Grouped'); assert.equal((await tree(folder.id)).length, 2);
    await undo(); assert(!(await tree()).some(item => item.title === 'Grouped'));
    assert((await tree()).some(item => item.id === f.links[0])); assert((await tree()).some(item => item.id === f.links[1]));
  });
  await test('More reverses, closes outside/Escape, search hides import/export', ['A01','A02','A03','S17'], async () => {
    await page.locator('#more-toggle').click(); await page.waitForTimeout(50); await page.keyboard.press('Escape');
    assert.equal(await page.locator('#more-toggle').getAttribute('aria-expanded'), 'false');
    await page.locator('#more-toggle').click(); await page.mouse.click(80, 600);
    assert.equal(await page.locator('#more-toggle').getAttribute('aria-expanded'), 'false');
    await page.keyboard.type('Root'); await page.locator('#search-bar.active').waitFor();
    await page.locator('#more-toggle').click(); assert(!(await page.locator('#more-import').isVisible())); assert(!(await page.locator('#more-export').isVisible()));
    assert(await page.locator('#more-customize').isVisible()); await screenshot('search-more');
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    assert(!(await page.locator('#search-bar').isVisible()));
  });
  await test('Theme hover rollback, keyboard commit and light/dark screenshots', ['A04','A05','A06','V01'], async () => {
    await page.locator('#more-toggle').click(); await page.locator('#more-customize').click();
    const committed = await page.locator('body').getAttribute('data-theme');
    await page.locator('[data-theme="blue"].theme-option').hover(); assert.equal(await page.locator('body').getAttribute('data-theme'), 'blue');
    await page.mouse.move(80,600); assert.equal(await page.locator('body').getAttribute('data-theme'), committed);
    await page.locator('[data-theme="blue"].theme-option').click();
    await poll(async()=>(await page.evaluate(()=>chrome.storage.local.get('theme'))).theme==='blue','theme commit');
    await page.keyboard.press('ArrowRight');
    await poll(async()=>(await page.evaluate(()=>chrome.storage.local.get('theme'))).theme==='lavender','keyboard theme commit');
    await page.keyboard.press('ArrowLeft');await page.keyboard.press('Enter');
    await poll(async()=>!(await page.locator('#theme-picker').evaluate(el=>el.classList.contains('active'))),'theme panel closed');
    await page.emulateMedia({ colorScheme: 'light' }); await screenshot('blue-light');
    await page.emulateMedia({ colorScheme: 'dark' }); await screenshot('blue-dark');
    await page.emulateMedia({ colorScheme: 'light' });
  });
  await test('Folder icon search, hover rollback, commit and reload', ['A08','A09','A10','A12'], async f => {
    await itemMenu(f.folders[0]); await page.locator('#context-change-icon').click();
    await page.locator('.folder-icon-search').fill('rocket');
    const choice = page.locator('.folder-icon-option[data-icon-name="rocket"]'); await choice.waitFor();
    await choice.click();
    await poll(async () => (await page.evaluate(async () => (await chrome.storage.local.get('folderIcons')).folderIcons))?.[f.folders[0]] === 'rocket', 'saved icon');
    await poll(async()=>folderIconMatches(f.folders[0],'rocket'),'saved custom icon geometry');
    const before = await row(f.folders[0]).locator('.list-item-icon').innerHTML();
    await page.reload(); await row(f.folders[0]).waitFor();
    assert.equal(await row(f.folders[0]).locator('.list-item-icon').innerHTML(), before);
  });
  await test('External bookmark change updates current list and search', ['P02','S18'], async f => {
    const external = await browser.context.newPage(); await external.goto(`chrome-extension://${extensionId}/newtab.html`);
    await external.evaluate(id => chrome.bookmarks.update(id, { title: 'External update' }), f.links[0]);
    await poll(async () => await row(f.links[0]).locator('.list-item-title').innerText() === 'External update', 'external row update');
    await page.keyboard.type('External'); await page.locator('#search-bar.active').waitFor();
    await poll(async () => await page.locator('[data-search-key]').count() >= 1, 'search result');
    await external.evaluate(id => chrome.bookmarks.remove(id), f.links[0]);
    await poll(async () => await row(f.links[0]).count() === 0, 'external delete in search'); await external.close();
  });
  await test('History pagination and explicit history deletion', ['S07','S08','S16'], async () => {
    await page.evaluate(async () => { for(let i=0;i<32;i++) await chrome.history.addUrl({url:`https://history.test/history-parity-${i}`}); });
    await page.keyboard.type('history-parity');
    await poll(async () => await page.locator('.browser-history-item').count() === 8, 'history eight results');
    await page.locator('.history-more-item').click();
    await poll(async () => await page.locator('.browser-history-item').count() === 28, 'history page adds 20');
    const history = page.locator('.browser-history-item').first(), url = await history.getAttribute('href');
    await history.click({button:'right'}); await page.locator('#context-delete').click();
    await poll(async () => !(await page.evaluate(() => chrome.history.search({text:'history-parity',maxResults:100,startTime:0}))).some(item=>item.url===url), 'history deletion');
  });
  await test('Reduced motion reverses More without transition', ['V06','A02'], async () => {
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.locator('#more-toggle').click(); await page.keyboard.press('Escape');
    assert.equal(await page.locator('#more-actions').evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
    await page.emulateMedia({reducedMotion:'no-preference'});
  });
  await test('Native blank-space box selection', ['M04','M05'], async f => {
    const first=await row(f.links[0]).boundingBox(), last=await row(f.links[2]).boundingBox();
    await page.mouse.move(first.x-15,first.y-2); await page.mouse.down(); await page.waitForTimeout(150);
    await page.mouse.move(last.x+last.width+15,last.y+last.height-2,{steps:15}); await page.mouse.up();
    assert.equal(await page.locator('.list-item.selected').count(),3);
    assert.equal(await page.locator('.selection-box').count(),0);
  });
  await test('Search cancellation reuses exact row objects across re-entry', ['S09','P10'], async f => {
    await page.evaluate(id => { window.__parityRow = document.querySelector(`[data-item-id="${id}"]`); },f.links[0]);
    for(let i=0;i<3;i++) {
      await page.keyboard.type('Root'); await page.locator('#search-bar.active').waitFor();
      await page.keyboard.press('Escape');
      await poll(async()=>await page.locator('#search-bar').isVisible()===false,'exit search');
      assert(await page.evaluate(()=>document.activeElement!==document.getElementById('search-input')));
      assert(await page.evaluate(id => document.querySelector(`[data-item-id="${id}"]`) === window.__parityRow,f.links[0]));
    }
  });
  await test('External title update preserves row, selection and keyboard focus', ['P02','P10'], async f => {
    await row(f.links[0]).click({modifiers:['Shift']});
    await page.evaluate(id => { window.__parityRow = document.querySelector(`[data-item-id="${id}"]`); },f.links[0]);
    await page.evaluate(id=>chrome.bookmarks.update(id,{title:'Retained identity'}),f.links[0]);
    await poll(async()=>await row(f.links[0]).locator('.list-item-title').innerText()==='Retained identity','title updated');
    assert(await page.evaluate(id=>document.querySelector(`[data-item-id="${id}"]`)===window.__parityRow,f.links[0]));
    assert(await row(f.links[0]).evaluate(el=>el.classList.contains('selected')&&el.classList.contains('keyboard-focused')));
  });
  await test('External update preserves inline draft node, focus and text selection', ['C06','P02'], async f => {
    await itemMenu(f.links[0]);await page.locator('#context-edit').click();
    await page.locator('.inline-bookmark-title').fill('Partial draft');
    await page.keyboard.press('ArrowLeft');
    const before=await page.locator('.inline-bookmark-title').evaluate(el=>{window.__parityInput=el;return el.selectionStart;});
    await page.evaluate(id=>chrome.bookmarks.update(id,{title:'Other external change'}),f.links[1]);
    await poll(async()=>await row(f.links[1]).locator('.list-item-title').innerText()==='Other external change','other title updated');
    assert(await page.locator('.inline-bookmark-title').evaluate(el=>el===window.__parityInput&&el===document.activeElement));
    assert.equal(await page.locator('.inline-bookmark-title').inputValue(),'Partial draft');
    assert.equal(await page.locator('.inline-bookmark-title').evaluate(el=>el.selectionStart),before);
    await page.keyboard.press('Escape');
  });
  await test('Injected bookmark create/update refusal retains draft and supports one retry', ['C02','C04','C06'], async f => {
    await bodyMenu();await page.locator('#body-context-add').click();
    await page.locator('.inline-bookmark-url').fill('retry.test/raw');await page.locator('.inline-bookmark-title').fill('Retry raw title');
    await page.evaluate(()=>{window.__realCreate=chrome.bookmarks.create;chrome.bookmarks.create=async()=>{throw Error('Injected create refusal');};});
    try {
      await page.keyboard.press('Enter');
      await poll(async()=>page.locator('.inline-bookmark-title').inputValue().then(value=>value==='Retry raw title'),'failed create draft restored');
      assert.equal(await page.locator('.inline-bookmark-url').inputValue(),'retry.test/raw');
      await poll(async()=>page.locator('.paste-notification').allTextContents().then(texts=>texts.includes('Could not save changes')),'create refusal toast');
    } finally {await page.evaluate(()=>{chrome.bookmarks.create=window.__realCreate;delete window.__realCreate;});}
    await page.locator('.inline-bookmark-title').press('Enter');
    await poll(async()=>(await tree()).filter(item=>item.title==='Retry raw title').length===1,'single create retry');
    await itemMenu(f.links[0]);await page.locator('#context-edit').click();
    await page.locator('.inline-bookmark-title').fill('Retained update title');await page.locator('.inline-bookmark-url').fill('retry.test/edited');
    await page.evaluate(()=>{window.__realUpdate=chrome.bookmarks.update;chrome.bookmarks.update=async()=>{throw Error('Injected update refusal');};});
    try {
      await page.locator('.inline-bookmark-title').press('Enter');
      await poll(async()=>page.locator('.inline-bookmark-title').inputValue().then(value=>value==='Retained update title'),'failed update draft restored');
      assert.equal(await page.locator('.inline-bookmark-url').inputValue(),'retry.test/edited');
      assert.equal((await tree()).find(item=>item.id===f.links[0]).title,'Root link 0');
    } finally {await page.evaluate(()=>{chrome.bookmarks.update=window.__realUpdate;delete window.__realUpdate;});}
    await page.locator('.inline-bookmark-title').press('Enter');
    await poll(async()=>(await tree()).find(item=>item.id===f.links[0])?.title==='Retained update title','same ID update retry');
    assert.equal((await tree()).find(item=>item.id===f.links[0]).url,'https://retry.test/edited');
    await poll(async()=>row(f.links[0]).getAttribute('href').then(href=>href==='https://retry.test/edited'),'retried update row URL metadata');
  });
  await test('Search keeps row identity through ranking, membership, highlights and folder metadata/icons', ['S18','P02','P10','A12'], async f => {
    await page.keyboard.type('Root');await poll(async()=>page.locator('.bookmarks-section .list-item').count().then(count=>count===5),'initial matching links');
    await page.evaluate(ids=>{window.__stableSearchRows=Object.fromEntries(ids.map(id=>[id,document.querySelector(`[data-item-id="${id}"]`)]));window.__stableSearchInput=document.activeElement;},f.links);
    await page.keyboard.press('ArrowDown');
    const focusedId=await page.locator('.keyboard-focused').getAttribute('data-item-id');
    await page.evaluate(id=>chrome.bookmarks.update(id,{title:'Root'}),f.links[4]);
    await poll(async()=>page.locator('.bookmarks-section .list-item').first().getAttribute('data-item-id').then(id=>id===f.links[4]),'ranked reorder');
    assert.equal(await page.locator('.keyboard-focused').getAttribute('data-item-id'),focusedId);
    assert(await page.evaluate(ids=>ids.every(id=>document.querySelector(`[data-item-id="${id}"]`)===window.__stableSearchRows[id])&&document.activeElement===window.__stableSearchInput,f.links));
    await page.locator('#search-input').fill('Roo');
    await poll(async()=>row(f.links[4]).locator('.list-item-title .search-match').innerText().then(text=>text==='Roo'),'highlight-only refresh');
    assert(await page.evaluate(id=>document.querySelector(`[data-item-id="${id}"]`)===window.__stableSearchRows[id],f.links[4]));
    await page.evaluate(id=>chrome.bookmarks.update(id,{title:'Root folder'}),f.folders[0]);
    await row(f.folders[0]).waitFor();
    await page.evaluate(id=>chrome.bookmarks.create({parentId:id,title:'Child',url:'https://child.test'}),f.folders[0]);
    await poll(async()=>row(f.folders[0]).locator('.list-item-meta').innerText().then(text=>text==='1'),'updated folder metadata');
    await page.evaluate(async id=>{const {folderIcons={}}=await chrome.storage.local.get('folderIcons');await chrome.storage.local.set({folderIcons:{...folderIcons,[id]:'rocket'}});},f.folders[0]);
    await poll(async()=>folderIconMatches(f.folders[0],'rocket'),'updated custom icon');
    const icon=await row(f.folders[0]).locator('.list-item-icon').innerHTML();
    await page.locator('#search-input').fill('Root');
    assert.equal(await row(f.folders[0]).locator('.list-item-icon').innerHTML(),icon);
    await page.evaluate(id=>chrome.bookmarks.update(id,{title:'Other folder'}),f.folders[0]);
    await poll(async()=>row(f.folders[0]).count().then(count=>count===0),'folder membership removed');
    await page.evaluate(id=>chrome.bookmarks.remove(id),f.links[2]);
    await poll(async()=>page.locator('.bookmarks-section .list-item').count().then(count=>count===4),'bookmark membership removed');
    assert(await page.evaluate(ids=>ids.every(id=>document.querySelector(`[data-item-id="${id}"]`)===window.__stableSearchRows[id]),f.links.filter((_,index)=>index!==2)));
    const ids=await page.locator('.bookmarks-section .list-item').evaluateAll(rows=>rows.map(row=>row.dataset.itemId));
    assert.deepEqual(ids,[f.links[4],f.links[0],f.links[1],f.links[3]]);
    assert(await page.locator('#search-input').evaluate(input=>input===window.__stableSearchInput&&input===document.activeElement));
  });
  await test('Back resolves moved folder ancestry and normalizes a deleted history target', ['N07','N09','P02'], async f => {
    await row(f.folders[1]).click();await row(f.nested).waitFor();await row(f.nested).click();
    await poll(async()=>page.url().endsWith(`#folder/${f.nested}`),'nested history entry');
    await page.keyboard.press('ArrowLeft');await row(f.nested).waitFor();
    await page.evaluate(({nested,parent})=>chrome.bookmarks.move(nested,{parentId:parent}),{nested:f.nested,parent:f.folders[2]});
    await poll(async()=>row(f.nested).count().then(count=>count===0),'moved folder leaves parent');
    await page.goBack();await poll(async()=>page.url().endsWith(`#folder/${f.nested}`),'back to moved folder');
    await poll(async()=>page.locator('#breadcrumb').innerText().then(text=>text.includes('Personal')&&text.includes('Nested')&&!text.includes('Work')),'canonical moved ancestry');
    await page.goForward();await poll(async()=>page.url().endsWith(`#folder/${f.folders[1]}`),'forward to Work');
    await page.evaluate(id=>chrome.bookmarks.removeTree(id),f.nested);
    await page.goBack();await poll(async()=>!page.url().includes('#folder/'),'deleted history URL normalized');
    await poll(async()=>page.locator('.list-item[data-item-id]').count().then(count=>count===8),'deleted target root rows');
  });
  await test('Saved custom cat icon has inline SVG on first visible frame without catalog preload', ['A12','P01'], async f => {
    await page.evaluate(id=>chrome.storage.local.set({folderIcons:{[id]:'cat'}}),f.folders[0]);
    let catRequests=0,catalogRequests=0;
    const catPattern=`chrome-extension://${extensionId}/folder-icons/cat.svg`;
    const requestListener=request=>{if(request.url().endsWith('/folder-icon-catalog.json'))catalogRequests++;};
    browser.context.on('request',requestListener);
    await browser.context.route(catPattern,async route=>{catRequests++;await new Promise(resolve=>setTimeout(resolve,200));await route.continue();});
    const probe=await browser.context.newPage();
    await probe.addInitScript(()=>{window.__firstVisibleFolder=null;const inspect=()=>{const row=document.querySelector('.list-item[data-type="folder"]');if(row&&row.getBoundingClientRect().height>0&&getComputedStyle(document.body).visibility!=='hidden'){window.__firstVisibleFolder={html:row.querySelector('.list-item-icon')?.innerHTML??'',time:performance.now()};return;}requestAnimationFrame(inspect);};requestAnimationFrame(inspect);});
    try {
      await probe.goto(`chrome-extension://${extensionId}/newtab.html`);
      await probe.waitForFunction(()=>window.__firstVisibleFolder!==null);
      const first=await probe.evaluate(()=>window.__firstVisibleFolder);
      const catPath=(await readFile('public/folder-icons/cat.svg','utf8')).match(/<path d="([^"]+)"/)?.[1];
      assert(first.html.includes('<svg')&&!!catPath&&first.html.includes(catPath),'saved icon must contain its actual inline SVG path on first visible frame');
      assert(!first.html.includes('mask-image'),'saved first-frame icon must not depend on an unresolved mask');
      assert.equal(catalogRequests,0,'full picker catalog must stay deferred');
      if(catRequests)assert(first.time>=150,'saved icon should wait for the delayed individual SVG');
      else report.limitations.push('Extension-asset routing did not intercept cat.svg; first-visible inline SVG and deferred catalog were asserted, but artificial 200ms delay was not exercised.');
      report.savedIconProbe={catRequests,catalogRequests,firstVisibleMs:first.time};
    } finally {await probe.close();browser.context.off('request',requestListener);await browser.context.unroute(catPattern);}
  });
  await test('Offline favicon shows SVG and recovery updates the same existing domain row', ['P03','P04','P02'], async () => {
    const png=await readFile('public/icons/icon16.png');
    let recovered=false,offlineRequests=0,recoveryRequests=0;
    const pattern='https://a.favicon.im/controlled-offline.test**';
    await browser.context.route(pattern,async route=>{if(!recovered){offlineRequests++;await route.abort('failed');}else{recoveryRequests++;await route.fulfill({contentType:'image/png',body:png});}});
    try {
      const first=await page.evaluate(()=>chrome.bookmarks.create({parentId:'2',title:'Offline first',url:'https://controlled-offline.test/first'}));
      await row(first.id).waitFor();await poll(async()=>offlineRequests>0,'controlled offline request');
      await page.waitForTimeout(100);
      const placeholders=page.locator('.list-item-icon [data-favicon-placeholder]');
      assert(await placeholders.count()>0);
      assert(await placeholders.evaluateAll(nodes=>nodes.every(node=>node.querySelector('svg path')&&node.getBoundingClientRect().width>0)),'every offline placeholder must be visible themed SVG');
      assert.equal(await row(first.id).locator('.list-item-icon img').count(),0,'offline fallback must not be a broken remote image');
      await page.evaluate(id=>{window.__offlineRow=document.querySelector(`[data-item-id="${id}"]`);},first.id);
      recovered=true;
      const second=await page.evaluate(()=>chrome.bookmarks.create({parentId:'2',title:'Recovered second',url:'https://controlled-offline.test/second'}));
      await row(second.id).waitFor();
      await poll(async()=>row(first.id).locator('.list-item-icon img').evaluateAll(images=>images.some(img=>img.src.startsWith('data:image/png')&&img.complete&&img.naturalWidth>0)),'existing row receives valid recovered PNG');
      await poll(async()=>row(second.id).locator('.list-item-icon img').evaluateAll(images=>images.some(img=>img.src.startsWith('data:image/png')&&img.complete&&img.naturalWidth>0)),'new same-domain row receives valid PNG');
      assert(await page.evaluate(id=>document.querySelector(`[data-item-id="${id}"]`)===window.__offlineRow,first.id));
      assert(recoveryRequests>0,'transient offline result must not suppress domain retry');
      report.faviconRecoveryProbe={offlineRequests,recoveryRequests};
    } finally {await browser.context.unroute(pattern);}
  });
  await test('Folder navigation, Back/Forward, deep hash and missing-folder recovery', ['N06','N07','N09'], async f => {
    await row(f.folders[1]).click();await row(f.nested).waitFor();await row(f.nested).click();
    await poll(async()=>page.url().endsWith(`#folder/${f.nested}`),'nested hash');
    await page.keyboard.press('ArrowLeft');await row(f.nested).waitFor();
    assert(await row(f.nested).evaluate(el=>el.classList.contains('keyboard-focused')));
    await page.goBack();await poll(async()=>page.url().endsWith(`#folder/${f.nested}`),'back');
    await poll(async()=>page.locator('.list-item[data-item-id]').count().then(count=>count===1),'back restores nested rows');
    await page.goForward();await poll(async()=>page.url().endsWith(`#folder/${f.folders[1]}`),'forward');
    await poll(async()=>row(f.nested).count().then(count=>count===1),'forward restores parent rows');
    await page.goto(`chrome-extension://${extensionId}/newtab.html#folder/${f.nested}`);await page.reload();
    await poll(async()=>page.locator('#breadcrumb').innerText().then(text=>text.includes('Nested')),'deep breadcrumb');
    await page.goto(`chrome-extension://${extensionId}/newtab.html#folder/99999999`);await page.reload();
    await poll(async()=>page.locator('.list-item[data-item-id]').count().then(count=>count===8),'invalid hash root');
    await poll(async()=>!page.url().includes('#folder/'),'invalid hash normalized to root');
  });
  await test('Malformed HTML import preserves existing bookmarks and reports failure', ['I01','I03'], async () => {
    const before=(await tree()).map(item=>item.id);const file=`${out}/malformed.html`;
    await writeFile(file,'<html><body><script>throw Error("not executed")</script>No bookmarks</body></html>');
    await page.locator('#more-toggle').click();const choosing=page.waitForEvent('filechooser');await page.locator('#more-import').click();
    await (await choosing).setFiles(file);
    await poll(async()=>page.locator('.paste-notification').allTextContents().then(texts=>texts.includes('Import failed')),'import error notification');
    assert.deepEqual((await tree()).map(item=>item.id),before);
  });
  await test('Theme and custom folder icon survive full profile restart', ['A06','A12'], async f => {
    await page.locator('#more-toggle').click();await page.locator('#more-customize').click();
    await page.locator('[data-theme="sage"].theme-option').click();await page.keyboard.press('Escape');
    await itemMenu(f.folders[0]);await page.locator('#context-change-icon').click();
    await page.locator('.folder-icon-search').fill('rocket');await page.locator('[data-icon-name="rocket"]').click();
    await poll(async()=>(await page.evaluate(()=>chrome.storage.local.get('folderIcons'))).folderIcons?.[f.folders[0]]==='rocket','saved icon');
    await browser.context.close();browser=await launch(profile);await attach();
    assert.equal(await page.locator('body').getAttribute('data-theme'),'sage');
    assert.equal((await page.evaluate(()=>chrome.storage.local.get('folderIcons'))).folderIcons[f.folders[0]],'rocket');
    await row(f.folders[0]).waitFor();assert(await folderIconMatches(f.folders[0],'rocket'));
  });
  await test('Open all creates group of direct links only', ['M13','M15'], async f => {
    await itemMenu(f.folders[1]); await page.locator('#context-open-all').click();
    await poll(async () => (await page.evaluate(() => chrome.tabGroups.query({}))).some(group => group.title === 'Work'), 'tab group');
    const group = (await page.evaluate(() => chrome.tabGroups.query({}))).find(group=>group.title==='Work');
    const tabs = await page.evaluate(id => chrome.tabs.query({groupId:id}),group.id);
    assert.equal(tabs.length,2); assert.equal(group.collapsed,false);
    if(legacyRun || process.env.BB_BROWSER_CLOSE_GROUP==='1')await page.evaluate(ids=>chrome.tabs.remove(ids),tabs.map(tab=>tab.id));
  });
  await test('Real export download then import file chooser roundtrip', ['I01','I02','I05','I07'], async () => {
    const initial = await page.evaluate(async () => { const visit=n=>({title:n.title,url:n.url??null,children:(n.children??[]).map(visit)}); return (await chrome.bookmarks.getSubTree('2'))[0].children.map(visit); });
    await page.locator('#more-toggle').click(); const downloading = page.waitForEvent('download'); await page.locator('#more-export').click();
    const download = await downloading; const file = `${out}/${download.suggestedFilename()}`; await download.saveAs(file);
    const html = await readFile(file,'utf8'); assert(html.includes('NETSCAPE-Bookmark-file-1')); assert(html.includes('Root link 4'));
    await page.evaluate(async () => {for(const item of await chrome.bookmarks.getChildren('2'))await chrome.bookmarks.removeTree(item.id);});
    await poll(async()=>await page.locator('.empty-state').count()===1,'empty root before import');
    await page.locator('#more-toggle').click(); const choosing = page.waitForEvent('filechooser'); await page.locator('#more-import').click();
    await (await choosing).setFiles(file);
    await poll(async()=>(await tree()).length===8,'imported root items');
    const final = await page.evaluate(async () => { const visit=n=>({title:n.title,url:n.url??null,children:(n.children??[]).map(visit)}); return (await chrome.bookmarks.getSubTree('2'))[0].children.map(visit); });
    assert.deepEqual(final,initial);
  });
  await test('Selected export downloads only chosen folder tree and links', ['I06','I05','M01'], async f => {
    await row(f.folders[1]).click({modifiers:['Shift']});await row(f.links[0]).click({modifiers:['Shift']});await row(f.links[1]).click({modifiers:['Shift']});
    assert.equal(await page.locator('.list-item.selected').count(),3);
    await itemMenu(f.links[0]);const downloading=page.waitForEvent('download');await page.locator('#context-export').click();
    const download=await downloading;const file=`${out}/${download.suggestedFilename()}`;await download.saveAs(file);
    const html=await readFile(file,'utf8');
    const exported=await page.evaluate(text=>{const doc=new DOMParser().parseFromString(text,'text/html');return {folders:Array.from(doc.querySelectorAll('H3')).map(el=>el.textContent),links:Array.from(doc.querySelectorAll('A')).map(el=>({title:el.textContent,url:el.getAttribute('HREF')}))};},html);
    assert.deepEqual(exported.folders,['Selected Bookmarks','Work','Nested']);
    assert.deepEqual(exported.links.map(item=>item.title),['Nested link','Work link 0','Work link 1','Root link 0','Root link 1']);
    assert(!html.includes('Root link 2'));assert(!html.includes('Personal'));assert.equal(exported.links[4].url,'https://root.test/1');
  });
  report.limitations.push('Toolbar action and browser page context menu require native browser-chrome controls; not covered by page automation.',
    'Measured comparisons, failure injection, all 15 theme colors, self/descendant drag and OS cancellation need separate evidence.',
    'Browser input is trusted Playwright/CDP mouse/keyboard automation; physical trackpad and OS-level input are outside this page-automation report. No DOM dispatch drag used.',
    'Screenshots recorded, but automated assertions alone do not establish pixel-by-pixel equivalence with legacy.',
    'Checklist IDs identify the covered subset of each scenario; one passing row in this report does not close every subcondition of the larger checklist ID.');
  report.finished=new Date().toISOString();
} finally { await save(`${out}/results.json`,report); await browser.context.close(); }

const lines=['# Независимые проверки Helium','',`Дата: ${report.started}. Helium: ${report.browser}. Профиль: \`${profile}\`.`,
  '', 'Production-сборка, реальные browser API на синтетических данных и trusted Playwright/CDP mouse/keyboard input. Ни один drag не использует dispatchEvent. HTTPS назначения и favicon запросы перехвачены локальными тестовыми ответами.',
  '', '| Проверка | Checklist | Результат |','| --- | --- | --- |',
  ...report.tests.map(t=>`| ${t.name} | ${t.ids.join(', ')} | ${t.status}${t.error?`: ${t.error.replace(/\u001b\[[0-9;]*m/g,'').replaceAll('|','/').replaceAll('\n',' ')}`:''} |`),
  '', 'Подробные результаты: `output/browser-agent/results.json`, снимки и скачанные HTML в той же папке.', '', '## Непроверенное', '', ...report.limitations.map(item=>`- ${item}`),
  '', `Page errors: ${report.errors.length}${report.errors.length?` (${report.errors.join('; ')})`:''}.`,''];
await writeFile(legacyRun?`${out}/report.md`:(process.env.BB_BROWSER_REPORT ?? 'docs/browser-findings.md'),lines.join('\n'));
if(report.tests.some(test=>test.status==='fail'||test.status==='blocked'))process.exitCode=1;
