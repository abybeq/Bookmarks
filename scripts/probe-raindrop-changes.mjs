// Finds out which Raindrop actions change which "last changed" markers, so
// sync can skip collections that did not change. Runs ONLY against the test
// account (token in output/raindrop-test-token.txt) and stops if the account
// holds more than a handful of items. Everything it creates goes into one
// "BB change probe" collection, removed at the end (its bookmarks are removed
// from Trash too).
// Run: node scripts/probe-raindrop-changes.mjs
import { readFile, writeFile } from 'node:fs/promises';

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
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------- Safety: test account only ----------
const listed = [...(await call('GET', '/collections')).items, ...(await call('GET', '/collections/childrens')).items];
const existing = { collections: new Set(listed.map(item => item._id)).size, raindrops: (await call('GET', '/raindrops/0?perpage=1')).count };
console.log('Account contents before probe:', existing);
if (existing.collections > 5 || existing.raindrops > 25) {
  console.error('This does not look like an empty test account. Stopping without changes.');
  process.exit(1);
}

let parent, child;
const createdDrops = new Set();
// Everything that might move when something changes.
async function snapshot() {
  const [user, roots, kids, stats, newest, trash] = await Promise.all([
    call('GET', '/user'), call('GET', '/collections'), call('GET', '/collections/childrens'),
    call('GET', '/user/stats'), call('GET', '/raindrops/0?sort=-lastUpdate&perpage=1'), call('GET', '/raindrops/-99?sort=-lastUpdate&perpage=1')
  ]);
  const col = id => { const c = [...roots.items, ...kids.items].find(item => item._id === id); return c && { lastUpdate: c.lastUpdate, lastAction: c.lastAction, count: c.count }; };
  const stat = id => stats.items.find(item => item._id === id)?.count;
  return {
    user: { lastUpdate: user.user.lastUpdate, lastAction: user.user.lastAction },
    parent: col(parent._id), child: col(child._id),
    unsortedCount: stat(-1), trashCount: stat(-99), allCount: stat(0),
    newestChanged: newest.items[0] && { id: newest.items[0]._id, lastUpdate: newest.items[0].lastUpdate },
    newestInTrash: trash.items[0] && { id: trash.items[0]._id, lastUpdate: trash.items[0].lastUpdate }
  };
}
function diff(before, after) {
  const changed = {};
  const walk = (a, b, path) => {
    if (a && typeof a === 'object' && b && typeof b === 'object') { for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[key], b[key], path ? `${path}.${key}` : key); return; }
    if (JSON.stringify(a) !== JSON.stringify(b)) changed[path] = [a, b];
  };
  walk(before, after, '');
  return Object.keys(changed);
}

const report = { existing, steps: [] };
try {
  parent = (await call('POST', '/collection', { title: `BB change probe ${Date.now()}` })).item;
  child = (await call('POST', '/collection', { title: 'Child', parent: { $id: parent._id } })).item;
  const seed = (await call('POST', '/raindrops', { items: ['A', 'B', 'C'].map(t => ({ title: t, link: `https://example.com/${t}`, collection: { $id: parent._id } })) })).items;
  seed.forEach(item => createdDrops.add(item._id));
  const [a, b, c] = seed;
  let unsortedDrop;
  const steps = [
    ['add bookmark', async () => { const d = (await call('POST', '/raindrop', { title: 'D', link: 'https://example.com/D', collection: { $id: parent._id } })).item; createdDrops.add(d._id); }],
    ['rename bookmark', () => call('PUT', `/raindrop/${a._id}`, { title: 'A renamed' })],
    ['change bookmark link', () => call('PUT', `/raindrop/${a._id}`, { link: 'https://example.com/A2' })],
    ['reorder bookmark (order 0)', () => call('PUT', `/raindrop/${c._id}`, { order: 0 })],
    ['move bookmark to child', () => call('PUT', `/raindrop/${b._id}`, { collection: { $id: child._id } })],
    ['delete bookmark (to Trash)', () => call('DELETE', `/raindrop/${b._id}`)],
    ['restore bookmark from Trash', () => call('PUT', `/raindrop/${b._id}`, { collection: { $id: parent._id } })],
    ['delete bookmark again', () => call('DELETE', `/raindrop/${b._id}`)],
    ['delete it from Trash forever', () => call('DELETE', `/raindrop/${b._id}`)],
    ['add bookmark to Unsorted', async () => { unsortedDrop = (await call('POST', '/raindrop', { title: 'U', link: 'https://example.com/U', collection: { $id: -1 } })).item; createdDrops.add(unsortedDrop._id); }],
    ['reorder in Unsorted', () => call('PUT', `/raindrop/${unsortedDrop._id}`, { order: 1 })],
    ['move Unsorted bookmark to collection', () => call('PUT', `/raindrop/${unsortedDrop._id}`, { collection: { $id: parent._id } })],
    ['change only the note', () => call('PUT', `/raindrop/${c._id}`, { note: 'hello' })],
    ['rename child collection', () => call('PUT', `/collection/${child._id}`, { title: 'Child renamed' })]
  ];
  let before = await snapshot();
  report.start = before;
  for (const [name, action] of steps) {
    await sleep(1500);
    await action();
    await sleep(1500);
    const after = await snapshot();
    const changed = diff(before, after);
    report.steps.push({ name, changed });
    console.log(name.padEnd(38), changed.join(', ') || 'NOTHING');
    before = after;
  }

  // ---------- One read for all bookmarks ----------
  // Does /raindrops/0 hold every bookmark of the account (Unsorted and nested
  // collections too), and does sorting by each item's `sort` (largest first)
  // give the same manual order as reading the collection itself?
  const extra = (await call('POST', '/raindrops', { items: ['E', 'F', 'G', 'H'].map(t => ({ title: t, link: `https://example.com/${t}`, collection: { $id: child._id } })) })).items;
  extra.forEach(item => createdDrops.add(item._id));
  await call('PUT', `/raindrop/${extra[0]._id}`, { order: 2 });
  await call('PUT', `/raindrop/${extra[3]._id}`, { order: 1 });
  await call('PUT', `/raindrop/${a._id}`, { order: 1 });
  await sleep(1500);
  const everything = [];
  for (let page = 0; ; page++) {
    const data = await call('GET', `/raindrops/0?perpage=50&page=${page}`);
    everything.push(...data.items);
    if (data.items.length < 50) break;
  }
  report.globalRead = {};
  for (const id of [parent._id, child._id, -1]) {
    const own = (await call('GET', `/raindrops/${id}?sort=-sort&perpage=50`)).items.map(item => item._id);
    const fromAll = everything.filter(item => (item.collection?.$id ?? item.collectionId) === id)
      .sort((x, y) => y.sort - x.sort).map(item => item._id);
    report.globalRead[id] = { same: JSON.stringify(own) === JSON.stringify(fromAll), own, fromAll };
    console.log('global read, collection', id, JSON.stringify(own) === JSON.stringify(fromAll) ? 'SAME ORDER' : 'DIFFERENT', own.length, fromAll.length);
  }

  // ---------- Many bookmarks in one request ----------
  // PUT /raindrops/{collection} with ids moves them; DELETE /raindrops/{collection}
  // with ids sends them to Trash. Which collection goes in the path?
  const batch = (await call('POST', '/raindrops', { items: ['M1', 'M2', 'M3', 'M4'].map(t => ({ title: t, link: `https://example.com/${t}`, collection: { $id: parent._id } })) })).items;
  batch.forEach(item => createdDrops.add(item._id));
  const where = async ids => Object.fromEntries(await Promise.all(ids.map(async id => {
    const item = (await call('GET', `/raindrop/${id}`)).item;
    return [id, item.collection?.$id ?? item.collectionId];
  })));
  const ids = batch.map(item => item._id);
  report.batch = {};
  try {
    report.batch.moveWithPath0 = await call('PUT', '/raindrops/0', { ids: ids.slice(0, 2), collection: { $id: child._id } }).then(r => ({ result: r.result, modified: r.modified }), e => String(e));
    report.batch.afterMove0 = await where(ids);
  } catch (error) { report.batch.moveWithPath0 = String(error); }
  try {
    report.batch.moveWithSourcePath = await call('PUT', `/raindrops/${parent._id}`, { ids: ids.slice(2), collection: { $id: child._id } }).then(r => ({ result: r.result, modified: r.modified }), e => String(e));
    report.batch.afterMoveSource = await where(ids);
  } catch (error) { report.batch.moveWithSourcePath = String(error); }
  try {
    report.batch.deleteWithPath0 = await call('DELETE', '/raindrops/0', { ids: [ids[0]] }).then(r => ({ result: r.result, modified: r.modified }), e => String(e));
    report.batch.afterDelete0 = await where(ids);
  } catch (error) { report.batch.deleteWithPath0 = String(error); }
  try {
    report.batch.deleteWithSourcePath = await call('DELETE', `/raindrops/${child._id}`, { ids: [ids[1], ids[2]] }).then(r => ({ result: r.result, modified: r.modified }), e => String(e));
    report.batch.afterDeleteSource = await where(ids);
  } catch (error) { report.batch.deleteWithSourcePath = String(error); }
  try {
    // Wrong path: ids[3] is in the child collection, the path names the parent.
    report.batch.deleteWithWrongPath = await call('DELETE', `/raindrops/${parent._id}`, { ids: [ids[3]] }).then(r => ({ result: r.result, modified: r.modified }), e => String(e));
    report.batch.afterDeleteWrong = await where(ids);
  } catch (error) { report.batch.deleteWithWrongPath = String(error); }
  console.log('batch', JSON.stringify(report.batch, null, 1));
} finally {
  // Clean up: collections first (their bookmarks go to Trash), then our own bookmarks out of Trash.
  for (const col of [child, parent]) if (col) await call('DELETE', `/collection/${col._id}`).catch(() => {});
  await sleep(1000);
  const trash = (await call('GET', '/raindrops/-99?perpage=50')).items;
  for (const item of trash) if (createdDrops.has(item._id)) await call('DELETE', `/raindrop/${item._id}`).catch(() => {});
  await writeFile('output/raindrop/change-probe-report.json', JSON.stringify(report, null, 2));
  console.log('Report: output/raindrop/change-probe-report.json');
}
