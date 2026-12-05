// Measures sync speed with a big Raindrop account, before and after a change.
// Uses ONLY the test account (token in output/raindrop-test-token.txt).
//
//   node scripts/bench-raindrop-sync.mjs seed      adds ~3000 "BB bench" bookmarks
//   BB_HEADLESS=1 node scripts/bench-raindrop-sync.mjs measure [label] [build folder]
//   node scripts/bench-raindrop-sync.mjs clean     removes every bench item, Trash included
//
// Seeding refuses to start unless the account is the small test account (the
// same check as the other live scripts). It remembers the account id, and
// measure and clean refuse to run on any other account.
import { readFile, rm } from 'node:fs/promises';
import { launch, save } from './helium.mjs';

const API = 'https://api.raindrop.io/rest/v1';
const token = (await readFile('output/raindrop-test-token.txt', 'utf8')).trim();
const ACCOUNT_FILE = 'output/raindrop/bench-account.json';
const PREFIX = 'BB bench';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let calls = 0;
async function call(method, path, body) {
  for (let attempt = 0; ; attempt++) {
    calls++;
    const response = await fetch(API + path, {
      method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    if (response.status === 429 && attempt < 5) { await sleep(20_000); continue; }
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(data)}`);
    return data;
  }
}
const collectionsNow = async () => {
  const list = [...(await call('GET', '/collections')).items, ...(await call('GET', '/collections/childrens')).items];
  return [...new Map(list.map(item => [item._id, item])).values()];
};
const userId = async () => (await call('GET', '/user')).user._id;
async function sameAccount() {
  const saved = JSON.parse(await readFile(ACCOUNT_FILE, 'utf8').catch(() => '{}'));
  if (!saved.id || saved.id !== await userId()) { console.error('Not the seeded test account. Stopping.'); process.exit(1); }
}

const [phase = 'measure', label = 'after', build = '.output/chrome-mv3'] = process.argv.slice(2);

if (phase === 'seed') {
  const cols = await collectionsNow();
  const existing = { collections: cols.length, raindrops: (await call('GET', '/raindrops/0?perpage=1')).count };
  console.log('Account before seeding:', existing);
  if (existing.collections > 5 || existing.raindrops > 25) { console.error('Not the small test account. Stopping without changes.'); process.exit(1); }
  await save(ACCOUNT_FILE, { id: await userId(), seededAt: new Date().toISOString() });
  // 40 collections of uneven size (two big, six medium, the rest small),
  // eight of the small ones nested, and 40 bookmarks in Unsorted.
  const sizes = [600, 400, ...Array(6).fill(150), ...Array(32).fill(33)];
  const ids = [];
  for (let i = 0; i < sizes.length; i++) {
    const parent = i >= 32 ? ids[i - 24] : undefined;
    const item = (await call('POST', '/collection', { title: `${PREFIX} ${String(i).padStart(2, '0')}`, ...(parent ? { parent: { $id: parent } } : {}) })).item;
    ids.push(item._id);
    await sleep(500);
  }
  const items = [];
  sizes.forEach((size, c) => { for (let n = 0; n < size; n++) items.push({ title: `Bench ${c}-${n}`, link: `https://example.com/bench/${c}/${n}`, collection: { $id: ids[c] } }); });
  for (let n = 0; n < 40; n++) items.push({ title: `${PREFIX} unsorted ${n}`, link: `https://example.com/bench/u/${n}`, collection: { $id: -1 } });
  for (let start = 0; start < items.length; start += 100) {
    await call('POST', '/raindrops', { items: items.slice(start, start + 100) });
    await sleep(600);
  }
  console.log('Seeded', items.length, 'bookmarks in', ids.length, 'collections. Requests:', calls);
  process.exit(0);
}

if (phase === 'clean') {
  await sameAccount();
  const bench = (await collectionsNow()).filter(item => item.title.startsWith(PREFIX));
  // Roots first: deleting a collection deletes its children too.
  for (const col of bench.filter(item => !item.parent)) { await call('DELETE', `/collection/${col._id}`).catch(() => {}); await sleep(500); }
  for (const col of bench.filter(item => item.parent)) await call('DELETE', `/collection/${col._id}`).catch(() => {});
  // Bench bookmarks in Unsorted go to Trash too.
  const unsorted = (await call('GET', '/raindrops/-1?perpage=50')).items.filter(item => item.title.startsWith(PREFIX));
  if (unsorted.length) await call('DELETE', '/raindrops/-1', { ids: unsorted.map(item => item._id) });
  // Then out of Trash for good, but only bench items (matched by their link).
  const doomed = [];
  for (let page = 0; ; page++) {
    const items = (await call('GET', `/raindrops/-99?perpage=50&page=${page}`)).items;
    doomed.push(...items.filter(item => item.link.startsWith('https://example.com/bench/')).map(item => item._id));
    if (items.length < 50) break;
    await sleep(500);
  }
  for (let start = 0; start < doomed.length; start += 100) {
    await call('DELETE', '/raindrops/-99', { ids: doomed.slice(start, start + 100) });
    await sleep(600);
  }
  const left = { collections: (await collectionsNow()).length, raindrops: (await call('GET', '/raindrops/0?perpage=1')).count, trash: (await call('GET', '/raindrops/-99?perpage=1')).count };
  console.log('Cleaned. Account now:', left);
  process.exit(0);
}

// ---------- measure ----------
await sameAccount();
const profile = `output/raindrop/bench-profile-${label}`;
await rm(profile, { recursive: true, force: true });
const { context, ids } = await launch(profile, [build]);
const extensionId = Object.entries(ids).find(([name]) => name.includes('local'))?.[1];
const page = await context.newPage();
await page.goto(`chrome-extension://${extensionId}/newtab.html`);
await page.evaluate(async () => { for (const n of await chrome.bookmarks.getChildren('2')) await chrome.bookmarks.removeTree(n.id); });
await page.evaluate(token => chrome.storage.local.set({ raindropAuth: { accessToken: token }, raindropStatus: { connected: true, phase: 'idle', linkedFolderIds: [] } }), token);
const send = message => page.evaluate(message => chrome.runtime.sendMessage(message), message);
const timed = async run => { const started = Date.now(); await run(); return Date.now() - started; };
const linkCount = () => page.evaluate(async () => {
  let n = 0; const walk = node => { if (node.url) n++; node.children?.forEach(walk); };
  (await chrome.bookmarks.getSubTree('2')).forEach(walk); return n;
});
const folderByTitle = title => page.evaluate(async title => (await chrome.bookmarks.search({ title }))[0]?.id, title);
const syncedIds = () => page.evaluate(async () => Object.keys((await chrome.storage.local.get('raindropState')).raindropState?.raindrops ?? {}));
const status = () => page.evaluate(async () => (await chrome.storage.local.get('raindropStatus')).raindropStatus);
const result = { label, build, startedAt: new Date().toISOString() };
const expected = (await call('GET', '/raindrops/0?perpage=1')).count;

try {
  // 1. First sync after connecting
  result.firstSyncMs = await timed(() => send({ type: 'raindrop:sync', reason: 'manual' }));
  result.linksAfterFirstSync = await linkCount();
  result.linksInRaindrop = expected;
  result.statusAfterFirstSync = (await status()).phase;

  // 2. Sync now with no news (everything is downloaded)
  result.syncNowMs = await timed(() => send({ type: 'raindrop:sync', reason: 'manual' }));

  // 3. Background check with no news (a tab opening; waits out the 15 s / 60 s gap)
  await sleep(61_000);
  result.backgroundCheckMs = await timed(() => send({ type: 'raindrop:sync', reason: 'open' }));

  // 4. A rename in Raindrop reaches the browser on the next background check
  const sample = (await call('GET', `/raindrops/${(await collectionsNow()).find(c => c.title === `${PREFIX} 05`)._id}?perpage=1`)).items[0];
  const newTitle = `Renamed in Raindrop ${label} ${Date.now()}`;
  await call('PUT', `/raindrop/${sample._id}`, { title: newTitle });
  await sleep(61_000);
  result.backgroundCheckWithChangeMs = await timed(() => send({ type: 'raindrop:sync', reason: 'open' }));
  result.renameArrived = Boolean(await folderByTitle(newTitle));

  // 5. Delete 40 bookmarks in the browser: time until Raindrop has them in Trash
  //    (above 50, sync stops and asks first, on purpose)
  const deleteFolder = await folderByTitle(label === 'before' ? `${PREFIX} 02` : `${PREFIX} 03`);
  const doomed = await page.evaluate(async id => (await chrome.bookmarks.getChildren(id)).filter(n => n.url).slice(0, 40).map(n => n.id), deleteFolder);
  let started = Date.now();
  await page.evaluate(async ids => { for (const id of ids) await chrome.bookmarks.remove(id); }, doomed);
  while (Date.now() - started < 120_000 && (await syncedIds()).some(id => doomed.includes(id))) await sleep(100);
  result.delete40Ms = Date.now() - started;

  // 6. Move 50 bookmarks to another folder: time until Raindrop has them there
  const from = await folderByTitle(label === 'before' ? `${PREFIX} 04` : `${PREFIX} 05`);
  const to = await folderByTitle(label === 'before' ? `${PREFIX} 10` : `${PREFIX} 11`);
  const moving = await page.evaluate(async id => (await chrome.bookmarks.getChildren(id)).filter(n => n.url).slice(0, 50).map(n => n.id), from);
  started = Date.now();
  await page.evaluate(async ({ ids, to }) => { for (const id of ids) await chrome.bookmarks.move(id, { parentId: to }); }, { ids: moving, to });
  const movedAll = () => page.evaluate(async ({ ids, to }) => {
    const state = (await chrome.storage.local.get('raindropState')).raindropState;
    return ids.every(id => state.raindrops[id]?.localParent === to);
  }, { ids: moving, to });
  while (Date.now() - started < 120_000 && !await movedAll()) await sleep(100);
  result.move50Ms = Date.now() - started;

  // Raindrop agrees with the browser after all of it
  await sleep(1000);
  result.linksInRaindropAtEnd = (await call('GET', '/raindrops/0?perpage=1')).count;
  await send({ type: 'raindrop:sync', reason: 'manual' });
  result.linksInBrowserAtEnd = await linkCount();
  result.statusAtEnd = (await status()).phase;
} finally {
  await save(`output/raindrop/bench-${label}.json`, result);
  console.log(JSON.stringify(result, null, 2));
  await context.close();
  await rm(profile, { recursive: true, force: true });
}
