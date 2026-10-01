import {launch, save} from './helium.mjs';
import {readFile, readdir, mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const evidence = 'docs/evidence/customization.json';
const profile = 'output/helium-customization-profile';
// Source-derived expected background palettes; tests read the rendered body,
// not a stylesheet rule selected by the same implementation under test.
const palettes = {
  frost: ['FFFFFF', 'EDF2FA', '3C3C3C', '282828'],
  default: ['FFFFFF', 'EFEDED', '3C3C3C', '282828'],
  blue: ['F9F9FF', 'E7E9F3', '333C4D', '1D2636'],
  lavender: ['FDF8FA', 'EAE9ED', '393B43', '24262E'],
  slate: ['FAF9F9', 'E9EAEA', '343D3F', '1E2729'],
  mint: ['F5FBF8', 'DAEEE9', '27413C', '102B27'],
  sage: ['F9FBF1', 'E5ECDD', '313F2C', '1C2918'],
  sand: ['FBF9F7', 'EAEAE6', '373D35', '212720'],
  amber: ['FFF9EE', 'EEE8E1', '423B21', '2C250C'],
  terra: ['FFF8F6', 'F2E8E5', '4F3625', '362111'],
  mocha: ['FFF8F6', 'EEE8EA', '463A31', '2F241C'],
  rose: ['FFF8F7', 'F2E7EB', '4F3439', '371F24'],
  blush: ['FFF8F7', 'EEE8EC', '46383A', '2F2425'],
  orchid: ['FFF7F9', 'F1E7F0', '493545', '32202F'],
  violet: ['FEF7FF', 'EDE7F2', '3F384D', '292335']
};
const catalog = JSON.parse(await readFile('.output/chrome-mv3/folder-icon-catalog.json', 'utf8'));
const hashes = async () => Object.fromEntries(await Promise.all(
  (await readdir('.output/chrome-mv3/chunks')).filter(name => name.endsWith('.js')).sort().map(async name => [
    name, createHash('sha256').update(await readFile(`.output/chrome-mv3/chunks/${name}`)).digest('hex')
  ])
));
const report = {
  started: new Date().toISOString(), buildJsSha256: await hashes(), tests: [], errors: [], knownFindings: [],
  method: 'Headed Helium with only v3 enabled, isolated synthetic bookmarks. Trusted browser mouse/keyboard actions; real persisted Chrome API state and rendered DOM are asserted. Storage/network refusals and delays are explicitly injected.',
  limitations: [
    'Native OS IME/composition, physical touch/trackpad and accessibility screen reader output are not exercised.',
    'All 15 themes are checked for rendered primary/secondary backgrounds in light/dark; this does not prove every shadow, glyph, asset or intermediate animation pixel.',
    'Feedback href/visibility are inspected; the link is never activated and no message is sent.',
    'A failed theme save rolls back persisted/rendered state but has no visible error notification, matching the legacy limitation; this is recorded rather than counted as a new regression.',
    'Controlled storage/catalog failures cover named single failures, not every concurrent ordering or browser-level storage outage.',
    'More opening/closing may lose initial focus during its visibility transition, matching shared legacy source. The suite records automatic focus separately and explicitly focuses a visible action before testing Tab order.',
    'Opening a folder context menu while More is open does not close More: both versions stop propagation in their item contextmenu handler, preventing the document More listener. This observed source-shared limitation is recorded separately from passed More subsets.'
  ]
};
await mkdir(`${profile}/checks`, {recursive: true});
const run = await launch(profile, ['.output/chrome-mv3']);
Object.assign(report, {browser: run.version, profile: run.profile, extensionId: run.ids['better bookmarks v3 (local)']});
const url = `chrome-extension://${report.extensionId}/newtab.html`;
await run.context.route('https://**/*', route => route.fulfill({status: 404, body: ''}));
let page, current;
run.context.on('page', p => p.on('pageerror', error => report.errors.push({test: current?.name, message: String(error)})));
const row = id => page.locator(`.list-item[data-item-id="${id}"]`);
const activeIcon = () => page.locator('.folder-icon-option.active');
const iconInput = () => page.locator('.folder-icon-search');
const themeOption = name => page.locator(`.theme-option[data-theme="${name}"]`);
async function poll(check, label, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw new Error(`Timed out: ${label}`);
}
async function settings() { return page.evaluate(() => chrome.storage.local.get(['theme', 'folderIcons'])); }
async function fresh() {
  const previous = run.context.pages();
  page = await run.context.newPage();
  for (const p of previous) await p.close();
  await page.addInitScript(() => {
    window.__customizationInput = [];
    for (const kind of ['click', 'keydown']) document.addEventListener(kind, event => window.__customizationInput.push({kind, trusted: event.isTrusted, target:event.target?.id || event.target?.closest?.('button')?.dataset.iconName || event.target?.tagName, detail:event.detail}), true);
  });
  await page.setViewportSize({width: 1280, height: 900});
  await page.emulateMedia({colorScheme: 'light', reducedMotion: 'no-preference'});
  await page.goto(url);
  const f = await page.evaluate(async () => {
    for (const n of await chrome.bookmarks.getChildren('2')) await chrome.bookmarks.removeTree(n.id);
    await chrome.storage.local.clear();
    const a = await chrome.bookmarks.create({parentId: '2', title: 'Customization folder'});
    const b = await chrome.bookmarks.create({parentId: '2', title: 'Second folder'});
    const link = await chrome.bookmarks.create({parentId: '2', title: 'Customization reference', url: 'https://customization.test/reference'});
    return {a: a.id, b: b.id, link: link.id};
  });
  await page.reload();
  await row(f.link).waitFor();
  return f;
}
async function themes(keyboard = false) {
  if (keyboard) {
    await page.locator('#more-toggle').press('Enter'); await page.locator('#more-bar[data-open]').waitFor();
    await poll(async()=>page.evaluate(()=>document.activeElement.id==='more-customize'),'keyboard More focus');
    await page.locator('#more-customize').press('Enter');
  }
  else { await page.locator('#more-toggle').click(); await page.locator('#more-customize').click(); }
  await page.locator('#theme-picker.active').waitFor();
}
async function icons(id) {
  await row(id).click({button: 'right'});
  await page.locator('#context-change-icon').click();
  await page.locator('#folder-icon-menu.active').waitFor();
  await iconInput().waitFor();
}
async function commitIcon(id, name) {
  await icons(id); await iconInput().fill(name);
  await page.locator(`.folder-icon-option[data-icon-name="${name}"]`).click();
  await poll(async () => (await settings()).folderIcons?.[id] === name, `persisted ${name}`);
}
async function test(name, ids, fn) {
  if (process.env.BB_CUSTOMIZATION_FILTER && !process.env.BB_CUSTOMIZATION_FILTER.split('|').some(part=>name.includes(part))) return;
  current = {name, ids, status: 'pending', observations: {}}; report.tests.push(current);
  try {
    const f = await fresh(); await fn(f, current.observations); current.status = 'pass';
    if (current.observations.folderContextCloseStatus === 'known legacy limitation') {
      current.status = 'partial';
      report.knownFindings.push({test:current.name,condition:'Opening the folder context menu leaves More open',status:'observed legacy limitation',reference:['reference/legacy/main.js:380','reference/legacy/modules/moreMenu.js:55'],observations:current.observations});
    }
  } catch (error) {
    current.status = /Target crashed|Target page, context or browser has been closed/.test(String(error)) ? 'blocked' : 'fail'; current.error = String(error); current.errorStack = error.stack;
    current.failureState = await page.evaluate(async()=>({url:location.href,active:{tag:document.activeElement?.tagName,id:document.activeElement?.id,classes:document.activeElement?.className},moreOpen:document.getElementById('more-bar')?.hasAttribute('data-open'),iconMenu:document.getElementById('folder-icon-menu')?.className,settings:await chrome.storage.local.get(['theme','folderIcons'])})).catch(()=>null);
    current.screenshot = `${profile}/checks/failed-${report.tests.length}.png`;
    await page.screenshot({path: current.screenshot}).catch(() => {});
  }
  if (page && !page.isClosed()) current.input = await page.evaluate(() => window.__customizationInput ?? []).catch(() => []);
  console.log(current.status, name, current.error ?? '');
  await save(evidence, report);
}

try {
  await test('All 15 theme keys: native clicks, persisted state, active accessibility and 30 rendered palettes', ['A04', 'A05', 'A06', 'A07'], async (_f, obs) => {
    await themes();
    assert.deepEqual(await page.locator('.theme-option').evaluateAll(options => options.map(o => o.dataset.theme)), Object.keys(palettes));
    obs.palettes = [];
    for (const mode of ['light', 'dark']) {
      await page.emulateMedia({colorScheme: mode});
      for (const [name, colors] of Object.entries(palettes)) {
        await themeOption(name).click(); await poll(async () => (await settings()).theme === name, `theme ${name}`);
        await page.mouse.move(20, 100);
        const actual = await page.locator('body').evaluate(body => {
          const style = getComputedStyle(body);
          return {attribute: body.getAttribute('data-theme'), primary: style.getPropertyValue('--bg-primary').trim().toUpperCase(), secondary: style.getPropertyValue('--bg-secondary').trim().toUpperCase(), background: style.backgroundColor};
        });
        const offset = mode === 'light' ? 0 : 2;
        assert.equal(actual.attribute, name === 'default' ? null : name);
        assert.equal(actual.primary, `#${colors[offset]}`); assert.equal(actual.secondary, `#${colors[offset + 1]}`);
        const rgb = colors[offset].match(/../g).map(value => parseInt(value, 16));
        assert.equal(actual.background, `rgb(${rgb.join(', ')})`);
        assert.equal(await themeOption(name).getAttribute('aria-pressed'), 'true');
        assert.equal(await themeOption(name).getAttribute('tabindex'), '0');
        assert.equal(await page.locator('.theme-option.active').count(), 1);
        obs.palettes.push({name, mode, ...actual});
      }
    }
  });
  await test('Theme keyboard Home/End, wrap, +/-1, scroll and Enter/Escape/outside isolation', ['A04', 'A05', 'A07', 'K13'], async (_f, obs) => {
    await page.setViewportSize({width: 360, height: 480}); await themes();
    await page.locator('.theme-option.active').focus();
    for (const [key, expected] of [['End','violet'], ['ArrowRight','frost'], ['ArrowLeft','violet'], ['Home','frost'], ['ArrowDown','default'], ['ArrowUp','frost']]) {
      await page.keyboard.press(key); await poll(async () => (await settings()).theme === expected, key);
      assert.equal(await page.evaluate(() => document.activeElement.dataset.theme), expected);
    }
    await page.keyboard.press('End');
    obs.scrollLeft = await page.locator('.theme-picker-content').evaluate(e => e.scrollLeft); assert(obs.scrollLeft > 0);
    const box = await themeOption('violet').boundingBox(); assert(box.x >= 0 && box.x + box.width <= 360);
    await page.keyboard.press('Enter'); assert.equal(await page.locator('#theme-picker.active').count(), 0);
    await themes(); await themeOption('blue').hover(); assert.equal(await page.locator('body').getAttribute('data-theme'), 'blue');
    await page.keyboard.press('Escape'); assert.equal(await page.locator('body').getAttribute('data-theme'), 'violet');
    await themes(); await themeOption('rose').hover(); await page.mouse.click(20, 80);
    assert.equal(await page.locator('#theme-picker.active').count(), 0); assert.equal((await settings()).theme, 'violet');
    assert.equal(await page.locator('body').getAttribute('data-theme'), 'violet');
  });
  await test('More inert/aria, explicit visible action Tab order, Escape and hidden search actions without Feedback activation', ['A01', 'A02', 'A03', 'S17'], async (f, obs) => {
    await page.locator('#more-toggle').click(); await page.locator('#more-bar[data-open]').waitFor();
    await page.waitForTimeout(220);
    obs.automaticOpenFocus = await page.evaluate(() => ({tag:document.activeElement.tagName,id:document.activeElement.id}));
    await page.locator('#more-customize').focus();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'more-customize');
    assert.deepEqual(await page.evaluate(() => ({actions:document.getElementById('more-actions').inert,toggle:document.getElementById('more-toggle').inert,aria:document.getElementById('more-toggle').getAttribute('aria-expanded')})), {actions:false,toggle:true,aria:'true'});
    for (const expected of ['more-import','more-export','more-feedback']) { await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement.id), expected); }
    assert((await page.locator('#more-feedback').getAttribute('href')).startsWith('mailto:'));
    await page.keyboard.press('Escape'); await page.waitForTimeout(220);
    obs.automaticCloseFocus = await page.evaluate(() => ({tag:document.activeElement.tagName,id:document.activeElement.id}));
    assert.equal(await page.locator('#more-bar[data-open]').count(),0);
    assert(await page.locator('#more-actions').evaluate(e => e.inert)); assert.equal(await page.locator('#more-toggle').getAttribute('aria-expanded'),'false');
    await page.locator('#more-toggle').click(); await row(f.a).click({button:'right'});
    await page.locator('#context-menu.active').waitFor();
    obs.folderContextClosesMore=await page.locator('#more-bar[data-open]').count()===0;
    obs.folderContextCloseStatus=obs.folderContextClosesMore?'pass':'known legacy limitation';
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    await page.keyboard.type('Customization'); await page.locator('#search-bar.active').waitFor(); await page.locator('#more-toggle').click();
    assert.equal(await page.locator('#more-import').isVisible(), false); assert.equal(await page.locator('#more-export').isVisible(), false);
    await page.locator('#more-customize').waitFor({state:'visible'}); await page.locator('#more-feedback').waitFor({state:'visible'});
    assert(await page.locator('#more-customize').isVisible()); assert(await page.locator('#more-feedback').isVisible());
    await page.locator('#more-customize').focus(); await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement.id), 'more-feedback');
    await page.keyboard.press('Escape'); assert.equal(await page.locator('#search-bar.active').count(), 1); await page.keyboard.press('Escape');
  });
  await test('Saved theme at first visible frame after delayed read, and denied read fallback retains storage', ['A06','P01'], async (_f, obs) => {
    await page.evaluate(() => chrome.storage.local.set({theme:'rose'}));
    await page.addInitScript(() => {
      const get = chrome.storage.local.get.bind(chrome.storage.local);
      chrome.storage.local.get = async (...args) => {if(args[0]==='theme')await new Promise(r=>setTimeout(r,200));return get(...args);};
      window.__firstTheme = null;
      const check=()=>{if(document.body&&getComputedStyle(document.body).visibility!=='hidden'){window.__firstTheme={theme:document.body.dataset.theme,time:performance.now()};return;}requestAnimationFrame(check);}; requestAnimationFrame(check);
    });
    await page.reload(); await row(_f.a).waitFor(); await poll(async()=>page.evaluate(()=>window.__firstTheme!==null),'first visible theme'); obs.firstVisible = await page.evaluate(() => window.__firstTheme);
    assert.equal(obs.firstVisible.theme, 'rose'); assert(obs.firstVisible.time >= 150);
    await page.addInitScript(() => {const get=chrome.storage.local.get.bind(chrome.storage.local);chrome.storage.local.get=async(...args)=>{if(args[0]==='theme')throw Error('Injected refused theme read');return get(...args);};});
    await page.reload(); await row(_f.a).waitFor(); assert.equal(await page.locator('body').getAttribute('data-theme'), 'frost');
    assert.equal((await page.evaluate(() => chrome.storage.local.get(['theme']))).theme, 'rose');
  });
  await test('Live theme write refusal restores saved state; legacy silent error is recorded', ['A06'], async (_f, obs) => {
    await page.evaluate(()=>chrome.storage.local.set({theme:'blue'})); await page.reload(); await row(_f.a).waitFor(); await themes();
    await page.evaluate(()=>{const set=chrome.storage.local.set.bind(chrome.storage.local);window.__deniedThemeWrites=0;chrome.storage.local.set=async v=>{if(v.theme==='rose'){window.__deniedThemeWrites++;throw Error('Injected refused theme save');}return set(v);};});
    await themeOption('rose').click(); await page.mouse.move(20,100);
    await poll(async()=>await page.evaluate(()=>window.__deniedThemeWrites)===1&&await page.locator('body').getAttribute('data-theme')==='blue','theme rollback');
    assert.equal((await settings()).theme,'blue'); obs.rollback=true;
    obs.notifications=await page.locator('.paste-notification').allTextContents();
    obs.visibleError = obs.notifications.some(text=>/could not|failed|error/i.test(text));
  });
  await test('Icon picker catalog 1402 exact ordered names, 6 columns and prefix/punctuation/synonym/no-results search', ['A08','A09','A10'], async (f, obs) => {
    await icons(f.a); const names=await page.locator('.folder-icon-option').evaluateAll(nodes=>nodes.map(n=>n.dataset.iconName));
    assert.equal(names.length,1402); assert.deepEqual(names,catalog.names); assert.equal(new Set(names).size,1402);
    const columns=await page.locator('.folder-icon-grid').evaluate(grid=>getComputedStyle(grid).gridTemplateColumns.split(' ').length); assert.equal(columns,6); obs.catalogCount=names.length;
    obs.queries=[];
    for(const [query, mustContain] of [['rOck','rocket'],['book-open','book-open'],['book open','book-open'],['space','rocket'],['zzzz-not-a-real-icon',null],['!!!','folder-closed']]){
      await iconInput().fill(query); const found=await page.locator('.folder-icon-option').evaluateAll(nodes=>nodes.map(n=>n.dataset.iconName));
      if(mustContain)assert(found.includes(mustContain),`${query} must contain ${mustContain}`);
      else {assert.equal(found.length,0);assert.equal(await page.locator('.folder-icon-empty').innerText(),'No icons');}
      if(query==='!!!')assert.equal(found.length,1402);
      obs.queries.push({query,count:found.length,first:found.slice(0,8)});
    }
  });
  await test('Icon keyboard +/-1 +/-6, clamps, scroll, option typing and Backspace redirect', ['A11','K13'], async (f, obs) => {
    await icons(f.a);
    for(const [key,index] of [['ArrowRight',1],['ArrowDown',7],['ArrowLeft',6],['ArrowUp',0],['ArrowLeft',0],['ArrowUp',0]]){
      await page.keyboard.press(key); assert.equal(await activeIcon().getAttribute('data-icon-name'),catalog.names[index]);
      assert.equal(await page.evaluate(()=>document.activeElement.dataset.iconName),catalog.names[index]);
    }
    await page.keyboard.type('rocket'); assert.equal(await iconInput().inputValue(),'rocket'); assert(await iconInput().evaluate(e=>e===document.activeElement));
    await page.locator('.folder-icon-option[data-icon-name="rocket"]').focus(); await page.keyboard.press('Backspace'); assert.equal(await iconInput().inputValue(),'rocke');
    await iconInput().fill('xmarks-lines'); assert.equal(await page.locator('.folder-icon-option').count(),1); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowRight'); assert.equal(await activeIcon().getAttribute('data-icon-name'),'xmarks-lines');
    await iconInput().fill('');
    for(let i=0;i<235;i++)await page.keyboard.press('ArrowDown');
    assert.equal(await activeIcon().getAttribute('data-icon-name'),'z'); await page.keyboard.press('ArrowRight'); assert.equal(await activeIcon().getAttribute('data-icon-name'),'z');
    obs.scrollTop=await page.locator('.folder-icon-menu-content').evaluate(e=>e.scrollTop); assert(obs.scrollTop>0);
    const option=await activeIcon().boundingBox(), panel=await page.locator('.folder-icon-menu-content').boundingBox(); assert(option.y>=panel.y+48&&option.y+option.height<=panel.y+panel.height-8+1);
    await page.keyboard.press('Enter'); await poll(async()=>(await settings()).folderIcons?.[f.a]==='z','keyboard icon save');
    assert.equal(await page.locator('#folder-icon-menu.active').count(),0);
  });
  await test('Icon hover preview, Escape/outside rollback, default removes stored mapping', ['A10','A12'], async (f, obs) => {
    await commitIcon(f.a,'rocket'); await poll(async()=>row(f.a).locator('.list-item-icon').innerHTML().then(h=>h.includes('<svg')),'committed inline icon');
    const original=await row(f.a).locator('.list-item-icon').innerHTML();
    for(const dismiss of ['Escape','outside']){
      await icons(f.a); await iconInput().fill('cat'); await page.locator('.folder-icon-option[data-icon-name="cat"]').hover();
      assert.notEqual(await row(f.a).locator('.list-item-icon').innerHTML(),original); assert.equal((await settings()).folderIcons[f.a],'rocket');
      if(dismiss==='Escape')await page.keyboard.press('Escape');else await page.mouse.click(20,100);
      assert.equal(await row(f.a).locator('.list-item-icon').innerHTML(),original);
    }
    await icons(f.a); await iconInput().fill('folder closed'); obs.beforeDefault=await settings(); await page.locator('.folder-icon-option[data-icon-name="folder-closed"]').click({position:{x:16,y:16}});
    await poll(async()=>!Object.hasOwn((await settings()).folderIcons,f.a),'default mapping removed');
    await page.reload(); await row(f.a).waitFor(); obs.defaultRemoved=true;
  });
  await test('Live icon write refusal restores original rendered icon/storage and visible notification', ['A12','A13'], async (f, obs) => {
    await commitIcon(f.a,'rocket'); await page.reload(); await row(f.a).waitFor(); const original=await row(f.a).locator('.list-item-icon').innerHTML();
    await icons(f.a); await iconInput().fill('cat');
    await page.evaluate(()=>{const set=chrome.storage.local.set.bind(chrome.storage.local);window.__deniedIconWrites=0;chrome.storage.local.set=async v=>{if(v.folderIcons){window.__deniedIconWrites++;throw Error('Injected refused icon save');}return set(v);};});
    await page.locator('.folder-icon-option[data-icon-name="cat"]').click();
    await poll(async()=>await page.locator('#folder-icon-menu.active').count()===0,'failed picker closes');
    assert.equal((await settings()).folderIcons[f.a],'rocket'); assert.equal(await row(f.a).locator('.list-item-icon').innerHTML(),original);
    assert.equal(await page.evaluate(()=>window.__deniedIconWrites),1); assert.equal(await page.locator('.paste-notification').innerText(),'Could not change folder icon'); obs.rollback=true;
  });
  await test('Picker viewport clamps above/below at 360x480 and last folder after scroll', ['A08','V04'], async (f, obs) => {
    await page.setViewportSize({width:360,height:480});
    const last=await page.evaluate(async()=>{let last;for(let i=0;i<35;i++)last=await chrome.bookmarks.create({parentId:'2',title:`Far folder ${i}`});return last.id;}); await row(last).waitFor();
    obs.positions=[];
    for(const id of [f.a,last]){
      await icons(id); const rect=await page.locator('#folder-icon-menu').boundingBox(); assert(rect.x>=10&&rect.x+rect.width<=350&&rect.y>=10&&rect.y+rect.height<=470);
      const direction=await page.locator('#folder-icon-menu').getAttribute('class'); obs.positions.push({id,rect,direction}); await page.keyboard.press('Escape');
    }
    assert(obs.positions.some(p=>p.direction.includes('above'))); assert(obs.positions.some(p=>p.direction.includes('below')));
  });
  for(const dismiss of ['outside','Escape'])await test(`Dismissed slow catalog picker never reopens after ${dismiss}`, ['A08','A12'], async (f, obs) => {
    let requests=0; const pattern=`chrome-extension://${report.extensionId}/folder-icon-catalog.json`;
    await page.route(pattern,async route=>{requests++;await new Promise(r=>setTimeout(r,450));await route.continue();});
    await row(f.a).click({button:'right'}); await page.locator('#context-change-icon').click(); await poll(()=>requests===1,'delayed catalog requested');
    if(dismiss==='outside')await page.mouse.click(20,100);else await page.keyboard.press('Escape');
    await page.waitForTimeout(700); obs.requests=requests; obs.dismiss=dismiss;
    assert.equal(await page.locator('#folder-icon-menu.active').count(),0,`late picker must stay dismissed after ${dismiss}`);
    assert.equal((await settings()).folderIcons?.[f.a],undefined); await page.unroute(pattern); await icons(f.a); assert.equal(await page.locator('.folder-icon-option').count(),1402);
  });

  await test('Trusted SVG/path folder navigation and context menu, plus default picker path click', ['N02','C01','A12'], async (f, obs) => {
    await page.evaluate(() => {window.__svgTargets=[];document.addEventListener('click',e=>window.__svgTargets.push({type:e.target.tagName,trusted:e.isTrusted}),true);document.addEventListener('contextmenu',e=>window.__svgTargets.push({type:e.target.tagName,trusted:e.isTrusted}),true);});
    await row(f.a).locator('.list-item-icon svg path').first().click();
    await poll(()=>page.evaluate(id=>location.hash.includes(id),f.a),'SVG folder navigation');
    await page.keyboard.press('ArrowLeft'); await row(f.a).waitFor();
    await row(f.a).locator('.list-item-icon svg path').first().click({button:'right'});
    await page.locator('#context-menu.active').waitFor(); await page.locator('#context-change-icon').click();
    await page.locator('#folder-icon-menu.active').waitFor(); await iconInput().fill('rocket');
    await page.locator('.folder-icon-option[data-icon-name="rocket"]').click(); await poll(async()=>(await settings()).folderIcons?.[f.a]==='rocket','rocket before default');
    await icons(f.a); await iconInput().fill('folder closed');
    await page.locator('.folder-icon-option[data-icon-name="folder-closed"] svg path').first().click();
    await poll(async()=>!Object.hasOwn((await settings()).folderIcons,f.a),'default path removes mapping');
    obs.targets=await page.evaluate(()=>window.__svgTargets); assert(obs.targets.filter(t=>t.trusted&&t.type.toLowerCase()==='path').length>=3);
  });
  for(const dismiss of ['outside','Escape'])await test(`Dismissed failed catalog after ${dismiss} is silent and next attempt retries`, ['A08','A12'], async (f, obs) => {
    let requests=0; const pattern=`chrome-extension://${report.extensionId}/folder-icon-catalog.json`;
    await page.route(pattern,async route=>{requests++;if(requests===1){await new Promise(r=>setTimeout(r,450));await route.fulfill({status:503,body:'controlled canceled failure'});}else await route.continue();});
    await row(f.a).click({button:'right'}); await page.locator('#context-change-icon').click(); await poll(()=>requests===1,'delayed failing request');
    if(dismiss==='outside')await page.mouse.click(20,100);else await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
    assert.equal(await page.locator('#folder-icon-menu.active').count(),0);
    assert.equal(await page.locator('.paste-notification').count(),0,'canceled failure must not toast');
    await icons(f.a); assert.equal(await page.locator('.folder-icon-option').count(),1402); assert.equal(requests,2); obs.requests=requests; obs.dismiss=dismiss;
  });
  await test('Catalog refusal is visible, no empty picker opens, next native attempt retries', ['A08','A12'], async (f, obs) => {
    let requests=0; const pattern=`chrome-extension://${report.extensionId}/folder-icon-catalog.json`;
    await page.route(pattern,route=>{requests++;return requests===1?route.fulfill({status:503,body:'controlled catalog unavailable'}):route.continue();});
    await row(f.a).click({button:'right'}); await page.locator('#context-change-icon').click();
    await poll(async()=>page.locator('.paste-notification').allTextContents().then(texts=>texts.some(t=>t.includes('Could not load folder icons'))),'visible catalog error');
    assert.equal(await page.locator('#folder-icon-menu.active').count(),0); await icons(f.a); assert.equal(await page.locator('.folder-icon-option').count(),1402); assert.equal(requests,2); obs.requests=requests;
  });
} finally {
  report.finished=new Date().toISOString(); report.buildJsSha256After=await hashes();
  report.buildUnchanged=JSON.stringify(report.buildJsSha256)===JSON.stringify(report.buildJsSha256After);
  if(!report.buildUnchanged)report.errors.push({message:'Production JavaScript changed during functional suite'});
  await save(evidence,report); await run.context.close();
}
if(report.tests.some(test=>test.status==='fail'||test.status==='blocked')||report.errors.length)process.exitCode=1;
