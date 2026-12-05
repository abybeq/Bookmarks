// Visual and behaviour check of the Raindrop sync UI with a faked "connected"
// status. No network: the background has no token, so it never calls Raindrop.
// Link and unlink requests still reach the background, which records them in
// its saved state; that is what the drag checks look at.
// Run: BB_HEADLESS=1 node scripts/verify-raindrop-ui.mjs
import { launch, save } from './helium.mjs';
import { rm } from 'node:fs/promises';

const profile = 'output/raindrop/ui-profile';
await rm(profile, { recursive: true, force: true });
const { context, ids } = await launch(profile, ['.output/chrome-mv3']);
const id = ids['better bookmarks v3 (local)'];
const page = await context.newPage();
await page.goto(`chrome-extension://${id}/newtab.html`);
const seeded = await page.evaluate(async () => {
  for (const n of await chrome.bookmarks.getChildren('2')) await chrome.bookmarks.removeTree(n.id);
  const local = await chrome.bookmarks.create({ parentId: '2', title: 'Design' });
  await chrome.bookmarks.create({ parentId: local.id, title: 'Figma', url: 'https://figma.com/' });
  const big = await chrome.bookmarks.create({ parentId: '2', title: 'Big local folder' });
  for (let i = 0; i < 60; i++) await chrome.bookmarks.create({ parentId: big.id, title: `Big ${i}`, url: `https://big.test/${i}` });
  const linked = await chrome.bookmarks.create({ parentId: '2', title: 'Design' });
  const unsorted = await chrome.bookmarks.create({ parentId: '2', title: 'Unsorted' });
  for (let i = 0; i < 3; i++) await chrome.bookmarks.create({ parentId: linked.id, title: `Link ${i}`, url: `https://example.test/${i}` });
  const sub = await chrome.bookmarks.create({ parentId: linked.id, title: 'Sub' });
  await chrome.bookmarks.create({ parentId: sub.id, title: 'Sub link', url: 'https://example.test/sub' });
  await chrome.bookmarks.create({ parentId: '2', title: 'Loose link', url: 'https://loose.test/' });
  // A saved sync state that matches the faked status, so the background keeps
  // the status consistent when it handles link and unlink requests.
  const entry = (localId, remoteId, title) => ({ localId, remoteId, localTitle: title, remoteTitle: title, localParent: '2', remoteParent: null,
    readOnly: false, childOrder: [], linkOrder: [] });
  await chrome.storage.local.set({
    raindropState: { version: 1, roots: [unsorted.id, linked.id], ignored: [], raindrops: {},
      collections: { [unsorted.id]: entry(unsorted.id, -1, 'Unsorted'), [linked.id]: entry(linked.id, 111, 'Design') } },
    raindropStatus: { connected: true, phase: 'idle', lastSyncAt: Date.now() - 2 * 60_000,
      linkedFolderIds: [unsorted.id, linked.id], unsortedFolderId: unsorted.id, readOnlyFolderIds: [] }
  });
  return { local: local.id, big: big.id, linked: linked.id, unsorted: unsorted.id, sub: sub.id };
});
await page.reload();
await page.waitForSelector('.list-section[data-section="synced"]');
await page.waitForTimeout(300);
const shot = name => page.screenshot({ path: `output/raindrop/${name}.png` });
// Every Raindrop question should show the Raindrop logo: record the icon each
// time the question dialog opens (kept in sessionStorage across reloads).
const watchQuestions = () => {
  const overlay = document.getElementById('choice-modal-overlay');
  if (!overlay) return;
  new MutationObserver(() => {
    if (!overlay.classList.contains('active')) return;
    const list = JSON.parse(sessionStorage.getItem('questionIcons') || '[]');
    list.push({ title: document.getElementById('choice-modal-title').textContent, logo: Boolean(document.querySelector('#choice-modal-icon svg.raindrop-logo')) });
    sessionStorage.setItem('questionIcons', JSON.stringify(list));
  }).observe(overlay, { attributes: true, attributeFilter: ['class'] });
};
await page.addInitScript(`document.addEventListener('DOMContentLoaded', ${watchQuestions.toString()})`);
await page.evaluate(watchQuestions);
const results = [];
const check = (label, ok, detail) => { results.push({ label, ok: Boolean(ok), detail }); console.log(ok ? '✓' : '✗', label, ok ? '' : JSON.stringify(detail)); };
const section = name => page.$$eval(`.list-section[data-section="${name}"] .list-item`, rows => rows.map(r => r.dataset.itemId));
const menuItems = async rowId => {
  await page.click(`.list-item[data-item-id="${rowId}"]`, { button: 'right' });
  const items = await page.$$eval('#context-menu .context-menu-item', all => all.filter(i => i.style.display !== 'none').map(i => i.textContent));
  await page.keyboard.press('Escape');
  return items;
};
const lastToast = () => page.evaluate(() => [...document.querySelectorAll('.notification, [class*="notification"]')].map(n => n.textContent.trim()).filter(Boolean).at(-1) ?? '');
const savedRoots = () => page.evaluate(async () => (await chrome.storage.local.get('raindropState')).raindropState?.roots ?? []);

// ---------- Groups ----------
const synced = await section('synced');
check('synced group on top with Unsorted first', JSON.stringify(synced) === JSON.stringify([seeded.unsorted, seeded.linked]), synced);
check('local folders in their own group', JSON.stringify(await section('folders')) === JSON.stringify([seeded.local, seeded.big]), await section('folders'));
check('Unsorted is first in the browser too', (await page.evaluate(async () => (await chrome.bookmarks.getChildren('2'))[0].id)) === seeded.unsorted);
check('no cloud marks', !(await page.$('[data-raindrop]')));
check('Unsorted cannot be picked up', (await page.getAttribute(`.list-item[data-item-id="${seeded.unsorted}"]`, 'draggable')) === 'false');
check('Unsorted shows the inbox icon', (await page.innerHTML(`.list-item[data-item-id="${seeded.unsorted}"] .list-item-icon`)) !== (await page.innerHTML(`.list-item[data-item-id="${seeded.linked}"] .list-item-icon`)));

// ---------- Status on hover ----------
check('status hidden without hover', (await page.$eval('.breadcrumb-sync', el => getComputedStyle(el).opacity)) === '0');
await page.mouse.move(10, 10);
await page.hover('.breadcrumb');
await page.waitForTimeout(150);
const hoverText = await page.$eval('.breadcrumb-sync', el => ({ opacity: getComputedStyle(el).opacity, text: el.textContent,
  isButton: el.querySelector('.breadcrumb-sync-button')?.textContent === 'Synced 2m ago' }));
check('hover shows "Synced 2m ago" as the Sync now button', hoverText.opacity === '1' && hoverText.text === 'Synced 2m ago' && hoverText.isButton, hoverText);
await page.hover('.breadcrumb-sync-button');
await page.waitForTimeout(150);
await shot('7-hover-status');
await page.evaluate(async () => {
  const { raindropStatus } = await chrome.storage.local.get('raindropStatus');
  await chrome.storage.local.set({ raindropStatus: { ...raindropStatus, phase: 'syncing' } });
});
await page.waitForTimeout(300);
await page.mouse.move(10, 600);
await page.waitForTimeout(200);
const syncingView = await page.$eval('.breadcrumb-sync-button', el => ({ text: el.textContent, disabled: el.disabled,
  opacity: getComputedStyle(el.closest('.breadcrumb-sync')).opacity }));
check('while syncing the same button reads "Syncing…" and stays visible without hover', syncingView.text === 'Syncing…' && syncingView.disabled && syncingView.opacity === '1', syncingView);
await page.evaluate(async () => {
  const { raindropStatus } = await chrome.storage.local.get('raindropStatus');
  await chrome.storage.local.set({ raindropStatus: { ...raindropStatus, phase: 'idle' } });
});
await page.waitForTimeout(300);
await page.mouse.move(10, 600);
await shot('8-groups');

// ---------- Menus ----------
const unsortedMenu = await menuItems(seeded.unsorted);
check('Unsorted menu has no Rename, Change icon, Delete or Remove', !unsortedMenu.some(t => /Rename|Change icon|Delete|Remove/.test(t)), unsortedMenu);
const linkedMenu = await menuItems(seeded.linked);
check('synced folder menu has Stop syncing', linkedMenu.includes('Stop syncing'), linkedMenu);
const localMenu = await menuItems(seeded.local);
check('local folder menu has Sync', localMenu.includes('Sync'), localMenu);
// Visible items in order, with "---" for a visible separator.
const menuLayout = async (rowId, shotName) => {
  await page.click(`.list-item[data-item-id="${rowId}"]`, { button: 'right' });
  await page.waitForTimeout(150);
  const layout = await page.$$eval('#context-menu > *', all => all.filter(el => getComputedStyle(el).display !== 'none')
    .map(el => el.classList.contains('context-menu-separator') ? '---' : el.textContent.trim()));
  if (shotName) await page.locator('#context-menu').screenshot({ path: `output/raindrop/${shotName}.png` });
  await page.keyboard.press('Escape');
  return layout;
};
const linkedLayout = await menuLayout(seeded.linked, 'menu-synced-folder');
check('synced folder menu in three groups', JSON.stringify(linkedLayout) === JSON.stringify(['Open all', 'Open in Raindrop', '---', 'Rename', 'Change icon', '---', 'Stop syncing', 'Delete']), linkedLayout);
const localLayout = await menuLayout(seeded.local, 'menu-local-folder');
check('local folder menu in three groups', JSON.stringify(localLayout) === JSON.stringify(['Open all', '---', 'Rename', 'Change icon', '---', 'Sync', 'Delete']), localLayout);
const unsortedLayout = await menuLayout(seeded.unsorted);
check('empty Unsorted menu: only Open in Raindrop', JSON.stringify(unsortedLayout) === JSON.stringify(['Open in Raindrop']), unsortedLayout);
const linkLayout = await menuLayout(await page.evaluate(async () => (await chrome.bookmarks.search({ title: 'Loose link' }))[0].id));
check('short link menu has no lines', JSON.stringify(linkLayout) === JSON.stringify(['Copy link', 'Edit', 'Delete']), linkLayout);
// Open in Raindrop opens the collection in a new tab
await page.click(`.list-item[data-item-id="${seeded.linked}"]`, { button: 'right' });
const [raindropTab] = await Promise.all([page.context().waitForEvent('page', { timeout: 5000 }).catch(() => null), page.click('#context-raindrop-open')]);
check('Open in Raindrop opens the collection', raindropTab && raindropTab.url().startsWith('https://app.raindrop.io/my/111') || (await raindropTab?.evaluate(() => location.href).catch(() => ''))?.includes('raindrop.io'), raindropTab?.url());
await raindropTab?.close();
await page.bringToFront();

// ---------- Delete key on Unsorted ----------
await page.click(`.list-item[data-item-id="${seeded.unsorted}"]`, { modifiers: ['Meta'] });
await page.keyboard.press('Backspace');
await page.waitForTimeout(300);
check('Unsorted is not offered for deletion', !(await page.$('#delete-modal-overlay.active, .modal-overlay.active')), await lastToast());
await page.keyboard.press('Escape');
await page.evaluate(() => document.activeElement?.blur());

// ---------- Drag between groups ----------
async function drag(sourceId, targetId, where) {
  const source = await page.$(`.list-item[data-item-id="${sourceId}"]`);
  const target = await page.$(`.list-item[data-item-id="${targetId}"]`);
  const s = await source.boundingBox(), t = await target.boundingBox();
  const y = where === 'before' ? t.y + 3 : where === 'after' ? t.y + t.height - 3 : t.y + t.height / 2;
  await page.mouse.move(s.x + 60, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(s.x + 64, s.y + s.height / 2 + 6, { steps: 4 });
  await page.mouse.move(t.x + 60, y, { steps: 12 });
  await page.waitForTimeout(where === 'inside' ? 500 : 200);
  await page.mouse.move(t.x + 61, y, { steps: 2 });
  await page.mouse.up();
  await page.waitForTimeout(900);
}

// Big local folder into the synced group: no question, it moves up at once.
// Undo then takes it back to the local group and its old spot.
const rootIdsNow = () => page.evaluate(async () => (await chrome.bookmarks.getChildren('2')).map(n => n.id));
const orderBeforeUpload = await rootIdsNow();
await page.evaluate(id => {
  window.__seenInSynced = false;
  const look = () => { if (document.querySelector(`.list-section[data-section="synced"] .list-item[data-item-id="${id}"]`)) window.__seenInSynced = true; };
  window.__uploadWatcher = new MutationObserver(look);
  window.__uploadWatcher.observe(document.body, { childList: true, subtree: true, attributes: true });
}, seeded.big);
await drag(seeded.big, seeded.unsorted, 'after');
check('uploading 60 bookmarks by dragging does not ask', !(await page.$('#choice-modal-overlay.active')));
check('the big folder moves to the synced group at once', await page.evaluate(() => { window.__uploadWatcher.disconnect(); return window.__seenInSynced; }));
check('and starts syncing', (await section('synced')).includes(seeded.big) && (await savedRoots()).includes(seeded.big) && /Folder started syncing/.test(await lastToast()),
  { synced: await section('synced'), roots: await savedRoots(), toast: await lastToast() });
await page.evaluate(() => document.activeElement?.blur());
await page.keyboard.press('Meta+z');
await page.waitForTimeout(900);
check('Undo takes it back to the local group', (await section('folders')).includes(seeded.big) && !(await savedRoots()).includes(seeded.big),
  { folders: await section('folders'), roots: await savedRoots(), toast: await lastToast() });
check('in its old spot', JSON.stringify(await rootIdsNow()) === JSON.stringify(orderBeforeUpload), { before: orderBeforeUpload, after: await rootIdsNow() });
await page.waitForTimeout(3600); // let the toast fade before the next step

// Small local folder dropped after Unsorted: linked without a question. Meanwhile
// a sync run that started earlier keeps writing the old groups (simulated here);
// the folder must stay in the synced group the whole time, without jumping back.
await page.evaluate(async () => {
  const stale = (await chrome.storage.local.get('raindropStatus')).raindropStatus;
  window.__staleWriter = setInterval(() => chrome.storage.local.set({ raindropStatus: { ...stale, lastSyncAt: Date.now() } }), 120);
});
await drag(seeded.local, seeded.unsorted, 'after');
const groupSamples = [];
for (let i = 0; i < 12; i++) { groupSamples.push((await section('synced')).includes(seeded.local)); await page.waitForTimeout(100); }
await page.evaluate(() => clearInterval(window.__staleWriter));
check('moved folder stays in the synced group while older statuses arrive', groupSamples.every(Boolean), groupSamples);
// The background's own answer brings the right groups back into storage.
await page.evaluate(async () => {
  const state = (await chrome.storage.local.get('raindropState')).raindropState;
  const current = (await chrome.storage.local.get('raindropStatus')).raindropStatus;
  await chrome.storage.local.set({ raindropStatus: { ...current, linkedFolderIds: [...state.roots] } });
});
check('small folder linked without a question', !(await page.$('#choice-modal-overlay.active')));
check('start-syncing toast shown', /Folder started syncing/.test(await lastToast()), await lastToast());
check('link request reached the background', (await savedRoots()).includes(seeded.local), { roots: await savedRoots(), synced: await section('synced'), folders: await section('folders'), toast: await lastToast(), order: await page.evaluate(async () => (await chrome.bookmarks.getChildren('2')).map(n => n.title)) });

// Synced folder dropped into the local group: asks, then deletes the collection.
const question = () => page.$eval('#choice-modal-overlay', el => el.classList.contains('active')
  ? { title: document.getElementById('choice-modal-title').textContent, text: document.getElementById('choice-modal-description').textContent } : null).catch(() => null);
await drag(seeded.linked, seeded.big, 'before');
const askedDelete = await question();
check('moving a synced folder down asks before deleting', askedDelete?.title === 'Stop syncing Design?' &&
  askedDelete.text === 'It stays here. In Raindrop, its 4 bookmarks move to Trash.', askedDelete);
await shot('11-delete-question');
check('delete question has one button', !(await page.isVisible('#choice-keep-btn')));
await page.mouse.click(40, 40); // outside the dialog
await page.waitForTimeout(900);
check('clicking outside keeps the folder synced', (await section('synced')).includes(seeded.linked) && (await savedRoots()).includes(seeded.linked), await section('synced'));
// This test browser is not signed in, so the background cannot delete the
// collection. That shows both halves: the folder moves down at once, then
// comes back with a toast when the request fails. (The live script checks the
// successful delete and its Undo against the real test account.)
await page.evaluate(id => {
  window.__seenInLocal = false;
  const look = () => { if (document.querySelector(`.list-section[data-section="folders"] .list-item[data-item-id="${id}"]`)) window.__seenInLocal = true; };
  window.__groupWatcher = new MutationObserver(look);
  window.__groupWatcher.observe(document.body, { childList: true, subtree: true, attributes: true });
}, seeded.linked);
const rootIds = () => page.evaluate(async () => (await chrome.bookmarks.getChildren('2')).map(n => n.id));
const orderBeforeDelete = await rootIds();
await page.evaluate(() => { window.__moves = []; chrome.bookmarks.onMoved.addListener((id, info) => window.__moves.push({ id, ...info, t: performance.now() | 0 })); });
await drag(seeded.linked, seeded.big, 'before');
await page.click('#choice-danger-btn').catch(() => {});
await page.waitForTimeout(900);
check('Delete moves the folder to the local group at once', await page.evaluate(() => { window.__groupWatcher.disconnect(); return window.__seenInLocal; }));
check('a failed delete puts the folder back into the synced group', (await section('synced')).includes(seeded.linked) && (await savedRoots()).includes(seeded.linked),
  { synced: await section('synced'), folders: await section('folders') });
check('in the same spot as before the drag', JSON.stringify(await rootIds()) === JSON.stringify(orderBeforeDelete), { before: orderBeforeDelete, after: await rootIds(), moves: await page.evaluate(() => window.__moves) });
check('and says why', (await lastToast()) === 'Could not stop syncing: Not signed in', await lastToast());
check('the long toast is shown whole', await page.$eval('.paste-notification:last-of-type span', el => el.scrollWidth <= el.clientWidth + 1));
await shot('11b-failed-delete-toast');

// Nothing goes above Unsorted, and folders cannot go inside it.
await drag(seeded.local, seeded.unsorted, 'inside');
const insideUnsorted = await page.evaluate(id => chrome.bookmarks.getChildren(id), seeded.unsorted);
check('folder not moved into Unsorted', insideUnsorted.length === 0, insideUnsorted.map(n => n.title));
check('Unsorted still first', (await section('synced'))[0] === seeded.unsorted, await section('synced'));

// ---------- Breadcrumb: a synced subfolder taken up to the root ----------
await page.evaluate(id => { location.hash = `#folder/${id}`; }, seeded.linked);
await page.reload();
await page.waitForSelector(`.list-item[data-item-id="${seeded.sub}"]`);
await page.waitForTimeout(300);
{
  const s = await (await page.$(`.list-item[data-item-id="${seeded.sub}"]`)).boundingBox();
  const crumb = await (await page.$('.breadcrumb-item[data-folder-id="2"]')).boundingBox();
  await page.mouse.move(s.x + 60, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(s.x + 64, s.y + s.height / 2 + 6, { steps: 4 });
  await page.mouse.move(crumb.x + crumb.width / 2, crumb.y + crumb.height / 2, { steps: 12 });
  await page.waitForTimeout(400);
  await page.mouse.move(crumb.x + crumb.width / 2 + 1, crumb.y + crumb.height / 2, { steps: 2 });
  await page.mouse.up();
  await page.waitForTimeout(900);
}
await page.click('.breadcrumb-item[data-folder-id="2"]');
await page.waitForSelector('.list-section[data-section="synced"]');
await page.waitForTimeout(300);
const syncedNow = await section('synced');
check('subfolder taken up by breadcrumb lands at the end of the synced group', syncedNow.at(-1) === seeded.sub, { synced: syncedNow, folders: await section('folders') });
const rootOrder = await page.evaluate(async () => (await chrome.bookmarks.getChildren('2')).map(n => n.id));
check('and in the browser it sits right after the synced folders',
  rootOrder.indexOf(seeded.sub) === Math.max(...syncedNow.filter(id => id !== seeded.sub).map(id => rootOrder.indexOf(id))) + 1, { rootOrder, syncedNow });
await shot('12-breadcrumb-up');

// ---------- More → Raindrop when connected: the bar stays, the menu sits on the button ----------
await page.click('#more-toggle');
await page.waitForTimeout(300);
await page.click('#more-raindrop');
await page.waitForTimeout(300);
const placement = await page.evaluate(() => {
  const menu = document.getElementById('raindrop-menu').getBoundingClientRect();
  const button = document.getElementById('more-raindrop').getBoundingClientRect();
  return { barOpen: document.getElementById('more-bar').hasAttribute('data-open'), menuOpen: document.getElementById('raindrop-menu').classList.contains('active'),
    above: menu.bottom <= button.top, centerGap: Math.abs((menu.left + menu.width / 2) - (button.left + button.width / 2)) };
});
check('More stays open and the Raindrop menu opens above its button', placement.barOpen && placement.menuOpen && placement.above && placement.centerGap < 2, placement);
await shot('13-raindrop-menu');
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
const afterEscape = await page.evaluate(() => ({ barOpen: document.getElementById('more-bar').hasAttribute('data-open'),
  menuOpen: document.getElementById('raindrop-menu').classList.contains('active'), focus: document.activeElement?.id }));
check('Escape closes only the Raindrop menu', afterEscape.barOpen && !afterEscape.menuOpen && afterEscape.focus === 'more-raindrop', afterEscape);
await page.click('#more-raindrop');
await page.waitForTimeout(300);
await page.click('#raindrop-disconnect');
await page.waitForTimeout(300);
const askedDisconnect = await page.$eval('#choice-modal-overlay', el => el.classList.contains('active') ? [document.getElementById('choice-modal-title').textContent, document.getElementById('choice-modal-description').textContent] : null);
check('Disconnect asks first and says folders stay in Raindrop', askedDisconnect?.[0] === 'Disconnect Raindrop?' && /stay in Raindrop/.test(askedDisconnect[1]), askedDisconnect);
await shot('14-disconnect-question');
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
check('Escape keeps Raindrop connected', (await page.evaluate(async () => (await chrome.storage.local.get('raindropStatus')).raindropStatus.connected)) === true);

// ---------- Several folders selected: Sync and Stop syncing in one go ----------
{
  await page.evaluate(() => { location.hash = ''; });
  const bulk = await page.evaluate(async () => {
    const ids = [];
    for (const title of ['Bulk A', 'Bulk B']) {
      const folder = await chrome.bookmarks.create({ parentId: '2', title });
      await chrome.bookmarks.create({ parentId: folder.id, title: `${title} link`, url: `https://bulk.test/${title.at(-1)}` });
      ids.push(folder.id);
    }
    return ids;
  });
  await page.reload();
  await page.waitForSelector(`.list-item[data-item-id="${bulk[1]}"]`);
  // Rows are selected by dragging a box from the empty space beside them.
  const selectBoth = async ids => {
    const first = await (await page.$(`.list-item[data-item-id="${ids[0]}"]`)).boundingBox();
    const last = await (await page.$(`.list-item[data-item-id="${ids[1]}"]`)).boundingBox();
    await page.mouse.move(first.x - 24, first.y + first.height / 2);
    await page.mouse.down();
    await page.mouse.move(first.x + 120, last.y + last.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(150);
  };
  const openMenuOn = async id => {
    await page.click(`.list-item[data-item-id="${id}"]`, { button: 'right' });
    return page.$$eval('#context-menu .context-menu-item', all => all.filter(i => i.style.display !== 'none').map(i => i.textContent));
  };
  await selectBoth(bulk);
  const localMenu = await openMenuOn(bulk[0]);
  check('two local folders: the menu has Sync', localMenu.includes('Sync') && !localMenu.includes('Stop syncing'), localMenu);
  await page.click('#context-raindrop-add');
  await page.waitForTimeout(150);
  check('Sync moves both to the synced group at once', (await section('synced')).filter(id => bulk.includes(id)).length === 2, await section('synced'));
  await page.waitForTimeout(800);
  check('both start syncing', (await savedRoots()).filter(id => bulk.includes(id)).length === 2 && /Folders started syncing/.test(await lastToast()),
    { roots: await savedRoots(), toast: await lastToast() });
  await page.waitForTimeout(3600);

  await selectBoth([bulk[1], seeded.big]);
  const mixedMenu = await openMenuOn(bulk[1]);
  check('a mixed selection shows both Sync and Stop syncing', mixedMenu.includes('Sync') && mixedMenu.includes('Stop syncing'), mixedMenu);
  await page.keyboard.press('Escape'); // closes the menu
  await page.keyboard.press('Escape'); // clears the selection
  await page.waitForTimeout(200);

  await selectBoth(bulk);
  const syncedMenu = await openMenuOn(bulk[1]);
  check('two synced folders: the menu has Stop syncing', syncedMenu.includes('Stop syncing') && !syncedMenu.includes('Sync'), syncedMenu);
  await page.click('#context-raindrop-remove');
  await page.waitForTimeout(300);
  const askedStop = await question();
  check('Stop syncing asks once for both', askedStop?.title === 'Stop syncing 2 folders?', askedStop);
  await page.click('#choice-danger-btn').catch(() => {});
  await page.waitForTimeout(150);
  check('Stop syncing moves both to the local group at once', (await section('folders')).filter(id => bulk.includes(id)).length === 2, await section('folders'));
  await page.waitForTimeout(800);
  check('both stop syncing', !(await savedRoots()).some(id => bulk.includes(id)) && /Folders stopped syncing/.test(await lastToast()),
    { roots: await savedRoots(), toast: await lastToast() });
  await shot('15-bulk-stop-syncing');
}

// ---------- Statuses that need attention stay visible ----------
for (const [phase, expected] of [['error', 'Sync failedSync now'], ['signin', 'Sign in to Raindrop'], ['confirm', 'Sync pausedReview']]) {
  await page.evaluate(async phase => {
    const { raindropStatus } = await chrome.storage.local.get('raindropStatus');
    await chrome.storage.local.set({ raindropStatus: { ...raindropStatus, phase, error: 'Network down', pendingDeletion: { inBrowser: 73, inRaindrop: 0 } } });
  }, phase);
  await page.waitForTimeout(300);
  if (phase === 'confirm') { await page.keyboard.press('Escape'); await page.waitForTimeout(200); }
  const view = await page.$eval('.breadcrumb-sync', el => ({ opacity: getComputedStyle(el).opacity, text: el.textContent }));
  check(`${phase} visible without hover`, view.opacity === '1' && view.text === expected, view);
}
await shot('10-error-status');

// ---------- Disconnected: one folder group, no status ----------
await page.evaluate(() => chrome.storage.local.set({ raindropStatus: { connected: false, phase: 'idle', linkedFolderIds: [] } }));
await page.waitForTimeout(400);
check('disconnected: no synced group', !(await page.$('.list-section[data-section="synced"]')));
check('disconnected: no status', !(await page.$('.breadcrumb-sync')));

await save('output/raindrop/ui-report.json', results);
const questionIcons = await page.evaluate(() => JSON.parse(sessionStorage.getItem('questionIcons') || '[]')).catch(() => []);
check('every Raindrop question shows the Raindrop logo', questionIcons.length >= 3 && questionIcons.every(q => q.logo), questionIcons);
console.log(`${results.filter(r => r.ok).length}/${results.length} checks passed`);
await context.close();
process.exit(results.every(r => r.ok) ? 0 : 1);
