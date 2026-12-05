// End-to-end check of Raindrop sync in Helium against a TEST Raindrop account.
// Token: output/raindrop-test-token.txt (a Raindrop "test token"; never commit it).
// Uses a fresh profile in output/, synthetic bookmarks, and cleans up the
// collections it created. Stops if the account does not look like a test account.
// Run: BB_HEADLESS=1 node scripts/verify-raindrop-live.mjs
import { readFile, rm } from 'node:fs/promises';
import { launch, save } from './helium.mjs';

const API = 'https://api.raindrop.io/rest/v1';
const token = (await readFile('output/raindrop-test-token.txt', 'utf8')).trim();
const call = async (method, path, body) => {
  const response = await fetch(API + path, {
    method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(data)}`);
  return data;
};
const titles = async collectionId => (await call('GET', `/raindrops/${collectionId}?sort=-sort&perpage=50`)).items.map(item => item.title);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const before = { roots: (await call('GET', '/collections')).items, children: (await call('GET', '/collections/childrens')).items };
const total = (await call('GET', '/raindrops/0?perpage=50')).count ?? 0;
// Raindrop's "childrens" list can repeat top-level collections; count each once.
const collectionCount = new Set([...before.roots, ...before.children].map(item => item._id)).size;
if (collectionCount > 5 || total > 25) {
  console.error('This does not look like a test account. Stopping without changes.');
  process.exit(1);
}

const stamp = Date.now().toString(36);
const name = title => `${title} ${stamp}`;
const createdCollections = [];
const results = [];
const check = (label, ok, detail) => { results.push({ label, ok: Boolean(ok), detail }); console.log(ok ? '✓' : '✗', label, ok ? '' : JSON.stringify(detail)); };

// ---------- Raindrop side ----------
const design = (await call('POST', '/collection', { title: name('Design') })).item; createdCollections.push(design._id);
const icons = (await call('POST', '/collection', { title: 'Icons', parent: { $id: design._id } })).item;
const drops = (await call('POST', '/raindrops', { items: ['Figma', 'Dribbble', 'Mobbin'].map((title, i) => ({ title, link: `https://live.example/${i}`, collection: { $id: design._id } })) })).items;
for (const [index, drop] of drops.entries()) await call('PUT', `/raindrop/${drop._id}`, { order: index });
await call('POST', '/raindrops', { items: [{ title: 'Lucide', link: 'https://live.example/lucide', collection: { $id: icons._id } }] });

// ---------- Browser side ----------
const profile = 'output/raindrop/live-profile';
await rm(profile, { recursive: true, force: true });
const { context, ids } = await launch(profile, ['.output/chrome-mv3']);
const extensionId = ids['better bookmarks v3 (local)'];
const page = await context.newPage();
await page.goto(`chrome-extension://${extensionId}/newtab.html`);
const local = await page.evaluate(async () => {
  for (const n of await chrome.bookmarks.getChildren('2')) await chrome.bookmarks.removeTree(n.id);
  const work = await chrome.bookmarks.create({ parentId: '2', title: 'Local work' });
  await chrome.bookmarks.create({ parentId: work.id, title: 'One', url: 'https://one.example/' });
  await chrome.bookmarks.create({ parentId: work.id, title: 'Two', url: 'https://two.example/' });
  await chrome.bookmarks.create({ parentId: '2', title: 'Loose link', url: 'https://loose.example/' });
  return { work: work.id };
});
await page.evaluate(token => chrome.storage.local.set({
  raindropAuth: { accessToken: token },
  raindropStatus: { connected: true, phase: 'idle', linkedFolderIds: [] }
}), token);

const send = message => page.evaluate(message => chrome.runtime.sendMessage(message), message);
const status = () => page.evaluate(async () => (await chrome.storage.local.get('raindropStatus')).raindropStatus);
const tree = () => page.evaluate(async () => {
  const [root] = await chrome.bookmarks.getSubTree('2');
  const strip = node => ({ id: node.id, title: node.title, url: node.url, children: node.children?.map(strip) });
  return strip(root).children;
});
const findLocal = (nodes, title) => { for (const n of nodes) { if (n.title === title) return n; const f = n.children && findLocal(n.children, title); if (f) return f; } return null; };
const waitPush = () => sleep(2500);

try {
  // 1. Connect: collections arrive as folders
  let started = Date.now();
  const reply = await send({ type: 'raindrop:sync', reason: 'manual' });
  check('first sync answered', reply?.ok, reply);
  report('connect', Date.now() - started);
  let nodes = await tree();
  const designLocal = nodes.find(n => n.title === name('Design'));
  check('collection became a root folder', designLocal, nodes.map(n => n.title));
  check('Unsorted folder exists', nodes.some(n => n.title === 'Unsorted'), nodes.map(n => n.title));
  check('local folder kept as is', nodes.find(n => n.id === local.work)?.children?.length === 2);
  check('links in Raindrop order', JSON.stringify(designLocal?.children.filter(n => n.url).map(n => n.title)) === JSON.stringify(['Figma', 'Dribbble', 'Mobbin']), designLocal?.children.map(n => n.title));
  check('subcollection with its link', findLocal(nodes, 'Icons')?.children?.[0]?.title === 'Lucide');
  const st = await status();
  check('status idle with time', st.phase === 'idle' && st.lastSyncAt, st);
  check('linked folders listed', st.linkedFolderIds.includes(designLocal?.id), st.linkedFolderIds);

  // 2. Browser rename goes out right away
  const figma = designLocal.children.find(n => n.title === 'Figma');
  await page.evaluate(id => chrome.bookmarks.update(id, { title: 'Figma renamed' }), figma.id);
  await waitPush();
  check('browser rename reached Raindrop', (await titles(design._id)).includes('Figma renamed'), await titles(design._id));

  // 3. Raindrop rename comes in on sync
  await call('PUT', `/raindrop/${drops[1]._id}`, { title: 'Dribbble from Raindrop' });
  await send({ type: 'raindrop:sync', reason: 'manual' });
  nodes = await tree();
  check('Raindrop rename reached the browser', findLocal(nodes, 'Dribbble from Raindrop'));

  // 4. Browser reorder: one move
  const parentId = designLocal.id;
  const mobbin = findLocal(nodes, 'Mobbin');
  await page.evaluate(({ id, parentId }) => chrome.bookmarks.move(id, { parentId, index: 0 }), { id: mobbin.id, parentId });
  await waitPush();
  check('browser reorder reached Raindrop', JSON.stringify(await titles(design._id)) === JSON.stringify(['Mobbin', 'Figma renamed', 'Dribbble from Raindrop']), await titles(design._id));

  // 5. Raindrop reorder comes in
  await call('PUT', `/raindrop/${drops[0]._id}`, { order: 0 });
  await send({ type: 'raindrop:sync', reason: 'manual' });
  nodes = await tree();
  const order = findLocal(nodes, name('Design')).children.filter(n => n.url).map(n => n.title);
  check('Raindrop reorder reached the browser', JSON.stringify(order) === JSON.stringify(await titles(design._id)), { order, remote: await titles(design._id) });

  // 6. Sync a local folder
  started = Date.now();
  await send({ type: 'raindrop:link', folderId: local.work });
  report('add folder', Date.now() - started);
  const work = (await call('GET', '/collections')).items.find(item => item.title === 'Local work');
  if (work) createdCollections.push(work._id);
  check('local folder became a collection', work);
  check('its links in order', work && JSON.stringify(await titles(work._id)) === JSON.stringify(['One', 'Two']), work && await titles(work._id));

  // 7. Browser delete → Raindrop Trash
  const two = findLocal(await tree(), 'Two');
  await page.evaluate(id => chrome.bookmarks.remove(id), two.id);
  await waitPush();
  check('browser delete reached Raindrop', work && JSON.stringify(await titles(work._id)) === JSON.stringify(['One']), work && await titles(work._id));
  check('deleted bookmark is in Trash', (await titles(-99)).includes('Two'));

  // 8. Root links are not synced
  check('root link not uploaded', !(await call('GET', '/raindrops/0?perpage=50&search=loose')).items.length);

  // 9. Screenshot of the page
  await page.reload();
  await page.waitForSelector('.list-section[data-section="synced"]');
  await page.screenshot({ path: 'output/raindrop/live-root.png' });

  // 10. Taking a folder out of Raindrop deletes the collection, keeps the folder
  await send({ type: 'raindrop:unlink', folderId: local.work });
  check('collection deleted in Raindrop', !(await call('GET', '/collections')).items.some(item => item._id === work?._id));
  check('folder kept in the browser with its bookmark', JSON.stringify(findLocal(await tree(), 'Local work')?.children?.map(n => n.title)) === JSON.stringify(['One']));
  check('folder no longer linked', !(await status()).linkedFolderIds.includes(local.work));
  await send({ type: 'raindrop:sync', reason: 'manual' });
  check('folder not uploaded again', !(await call('GET', '/collections')).items.some(item => item.title === 'Local work'));

  // 11. Collection deleted in Raindrop → folder deleted
  await call('DELETE', `/collection/${design._id}`);
  await send({ type: 'raindrop:sync', reason: 'manual' });
  check('folder deleted after Raindrop deletion', !findLocal(await tree(), name('Design')));

  // 12. Dragging a local folder into the synced group uploads it
  const dragged = await page.evaluate(async () => {
    const folder = await chrome.bookmarks.create({ parentId: '2', title: 'Dragged in' });
    await chrome.bookmarks.create({ parentId: folder.id, title: 'Dragged link', url: 'https://live.example/dragged' });
    return folder.id;
  });
  await page.reload();
  await page.waitForSelector('.list-section[data-section="synced"]');
  const source = await (await page.$(`.list-item[data-item-id="${dragged}"]`)).boundingBox();
  const unsortedRow = await (await page.$('.list-section[data-section="synced"] .list-item[data-pinned]')).boundingBox();
  await page.mouse.move(source.x + 60, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(source.x + 64, source.y + source.height / 2 + 6, { steps: 4 });
  await page.mouse.move(unsortedRow.x + 60, unsortedRow.y + unsortedRow.height - 3, { steps: 12 });
  await sleep(200);
  await page.mouse.up();
  await sleep(3000);
  const draggedCollection = (await call('GET', '/collections')).items.find(item => item.title === 'Dragged in');
  if (draggedCollection) createdCollections.push(draggedCollection._id);
  check('dragged folder became a collection', draggedCollection);
  check('dragged folder link uploaded', draggedCollection && (await titles(draggedCollection._id)).includes('Dragged link'));
  check('dragged folder shown in the synced group', (await page.$$eval('.list-section[data-section="synced"] .list-item', rows => rows.map(r => r.dataset.itemId))).includes(dragged));
  await page.screenshot({ path: 'output/raindrop/live-dragged.png' });

  const draggedLinkId = draggedCollection && (await call('GET', `/raindrops/${draggedCollection._id}?perpage=50`)).items.find(item => item.title === 'Dragged link')?._id;

  // 13. Dragging it back down asks, then deletes the collection
  const droppedRow = await (await page.$(`.list-item[data-item-id="${dragged}"]`)).boundingBox();
  const localRow = await (await page.$('.list-section[data-section="folders"] .list-item')).boundingBox();
  await page.mouse.move(droppedRow.x + 60, droppedRow.y + droppedRow.height / 2);
  await page.mouse.down();
  await page.mouse.move(droppedRow.x + 64, droppedRow.y + droppedRow.height / 2 + 6, { steps: 4 });
  await page.mouse.move(localRow.x + 60, localRow.y + 3, { steps: 12 });
  await sleep(200);
  await page.mouse.up();
  await sleep(500);
  const asked = await page.$eval('#choice-modal-title', el => el.closest('.active') ? el.textContent : null).catch(() => null);
  check('dragging down asks before deleting', asked === 'Stop syncing Dragged in?', asked);
  await page.click('#choice-danger-btn').catch(() => {});
  await sleep(3000);
  check('dragged-down folder deleted in Raindrop', !(await call('GET', '/collections')).items.some(item => item._id === draggedCollection?._id));
  check('dragged-down folder kept locally', (await page.$$eval('.list-section[data-section="folders"] .list-item', rows => rows.map(r => r.dataset.itemId))).includes(dragged));

  // 14. Undo puts it back up, with the same Raindrop bookmark taken out of Trash
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Meta+z');
  await sleep(4000);
  const back = (await call('GET', '/collections')).items.find(item => item.title === 'Dragged in');
  if (back) createdCollections.push(back._id);
  check('Undo brings the folder back to Raindrop', back);
  check('with the same bookmark, taken out of Trash', back && (await call('GET', `/raindrops/${back._id}?perpage=50`)).items.some(item => item._id === draggedLinkId), { draggedLinkId });
  check('and shows it in the synced group again', (await page.$$eval('.list-section[data-section="synced"] .list-item', rows => rows.map(r => r.dataset.itemId))).includes(dragged));

  // 15. A second sync writes nothing new
  const snapshot = JSON.stringify(await tree());
  await send({ type: 'raindrop:sync', reason: 'manual' });
  check('second sync is stable', snapshot === JSON.stringify(await tree()));

  // 16. Disconnect removes the synced folders and keeps local ones; signing in
  // again brings each collection back once
  const linkedNow = (await status()).linkedFolderIds ?? [];
  const syncedTitles = (await tree()).filter(n => !n.url && linkedNow.includes(n.id)).map(n => n.title);
  const disconnectReply = await send({ type: 'raindrop:disconnect' });
  check('disconnect answered', disconnectReply?.ok, disconnectReply);
  let rootTitles = (await tree()).map(n => n.title);
  check('synced folders removed from the browser', !rootTitles.includes('Unsorted') && !rootTitles.includes('Dragged in'), rootTitles);
  check('local folders kept', rootTitles.includes('Local work'), rootTitles);
  check('collections still in Raindrop', (await call('GET', '/collections')).items.some(item => item.title === 'Dragged in'));
  await page.evaluate(token => chrome.storage.local.set({ raindropAuth: { accessToken: token }, raindropStatus: { connected: true, phase: 'idle', linkedFolderIds: [] } }), token);
  await send({ type: 'raindrop:sync', reason: 'manual' });
  rootTitles = (await tree()).map(n => n.title);
  check('signing in again brings each collection back once', syncedTitles.every(title => rootTitles.filter(t => t === title).length === 1), { syncedTitles, rootTitles });
} finally {
  for (const id of createdCollections) await call('DELETE', `/collection/${id}`).catch(() => {});
  // Remove this run's bookmarks from Trash for good.
  const trash = (await call('GET', '/raindrops/-99?perpage=50')).items.filter(item => item.link.includes('live.example') || /one\.example|two\.example/.test(item.link));
  for (const item of trash) await call('DELETE', `/raindrop/${item._id}`).catch(() => {});
  await context.close();
}
function report(label, ms) { console.log(`  ${label}: ${ms} ms`); }
await save('output/raindrop/live-report.json', results);
console.log(`${results.filter(r => r.ok).length}/${results.length} checks passed`);
process.exit(results.every(r => r.ok) ? 0 : 1);
