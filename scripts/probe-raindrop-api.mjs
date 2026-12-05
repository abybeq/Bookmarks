// Checks the Raindrop API behaviour that sync relies on but the docs leave open.
// Runs ONLY against a test account: the token comes from
// output/raindrop-test-token.txt and the script stops if the account already
// holds more than a handful of items. Everything it creates goes into one
// "BB probe" collection, which it deletes at the end (bookmarks are removed
// from Trash too).
// Run: node scripts/probe-raindrop-api.mjs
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
const titles = async collectionId => (await call('GET', `/raindrops/${collectionId}?sort=-sort&perpage=50`)).items.map(item => item.title);

// ---------- Safety: test account only ----------
const roots = (await call('GET', '/collections')).items;
const children = (await call('GET', '/collections/childrens')).items;
const all = await call('GET', '/raindrops/0?perpage=50');
const existing = { collections: roots.length + children.length, raindrops: all.count ?? all.items.length };
console.log('Account contents before probe:', existing);
if (existing.collections > 5 || existing.raindrops > 25) {
  console.error('This does not look like an empty test account. Stopping without changes.');
  process.exit(1);
}

const report = { existing };
let probe;
const created = [];
try {
  // Root collection and where it lands in the sidebar groups
  probe = (await call('POST', '/collection', { title: `BB probe ${Date.now()}` })).item;
  report.rootCreated = { id: probe._id, sort: probe.sort, parent: probe.parent ?? null };
  const user = (await call('GET', '/user')).user;
  report.rootInGroups = (user.groups ?? []).map(group => ({ title: group.title, has: (group.collections ?? []).includes(probe._id), position: (group.collections ?? []).indexOf(probe._id) }));

  // Child collections: default sort values, then a reorder
  const kids = [];
  for (const title of ['C1', 'C2', 'C3']) kids.push((await call('POST', '/collection', { title, parent: { $id: probe._id } })).item);
  const readKids = async () => (await call('GET', '/collections/childrens')).items
    .filter(item => item.parent?.$id === probe._id).map(item => ({ title: item.title, sort: item.sort }));
  report.childrenAfterCreate = await readKids();
  await call('PUT', `/collection/${kids[2]._id}`, { sort: 99 });
  report.childrenAfterSort99OnC3 = await readKids();

  // Moving a child to the root and back
  try {
    const moved = (await call('PUT', `/collection/${kids[0]._id}`, { parent: { $id: null } })).item;
    report.moveToRootWithNullId = { parent: moved.parent ?? null };
  } catch (error) { report.moveToRootWithNullId = String(error); }
  try {
    const moved = (await call('PUT', `/collection/${kids[0]._id}`, { parent: { $id: probe._id } })).item;
    report.moveBack = { parent: moved.parent ?? null };
  } catch (error) { report.moveBack = String(error); }

  // Raindrops: where new ones land, then what `order` means
  const batch = (await call('POST', '/raindrops', { items: ['A', 'B', 'C', 'D'].map(title => ({ title, link: `https://probe.example/${title}`, collection: { $id: probe._id } })) })).items;
  created.push(...batch.map(item => item._id));
  report.batchReturnedOrder = batch.map(item => item.title);
  report.listAfterBatch = await titles(probe._id);
  const id = title => batch.find(item => item.title === title)._id;
  // Put the list in a known state A B C D with order moves.
  for (const [index, title] of ['A', 'B', 'C', 'D'].entries()) await call('PUT', `/raindrop/${id(title)}`, { order: index });
  report.afterOrdering0to3 = await titles(probe._id);
  await call('PUT', `/raindrop/${id('A')}`, { order: 2 });
  report.afterAOrder2 = await titles(probe._id); // insert-at-index after removal → B C A D
  await call('PUT', `/raindrop/${id('D')}`, { order: 0 });
  report.afterDOrder0 = await titles(probe._id);
  // A single create: where does it land?
  const single = (await call('POST', '/raindrop', { title: 'E', link: 'https://probe.example/E', collection: { $id: probe._id } })).item;
  created.push(single._id);
  report.afterSingleCreate = await titles(probe._id);
  // Moving a raindrop into another collection: where does it land?
  await call('PUT', `/raindrop/${id('B')}`, { collection: { $id: kids[1]._id } });
  await call('POST', '/raindrops', { items: [{ title: 'X', link: 'https://probe.example/X', collection: { $id: kids[1]._id } }] })
    .then(data => created.push(...data.items.map(item => item._id)));
  await call('PUT', `/raindrop/${id('C')}`, { collection: { $id: kids[1]._id } });
  report.childAfterMovesIn = await titles(kids[1]._id); // B, X, then C moved in
  // Updating the title only must keep tags and notes.
  await call('PUT', `/raindrop/${id('D')}`, { tags: ['keep-me'], note: 'keep me' });
  const kept = (await call('PUT', `/raindrop/${id('D')}`, { title: 'D renamed' })).item;
  report.fieldsKeptOnTitleUpdate = { tags: kept.tags, note: kept.note };
  // Link tidying
  const tidy = (await call('POST', '/raindrop', { title: 'Tidy', link: 'https://probe.example', collection: { $id: probe._id } })).item;
  created.push(tidy._id);
  report.linkTidy = { sent: 'https://probe.example', stored: tidy.link };
  // A trashed raindrop disappears from collection 0
  await call('DELETE', `/raindrop/${id('A')}`);
  report.trashedInAll = (await call('GET', '/raindrops/0?perpage=50')).items.some(item => item._id === id('A'));
  report.access = (await call('GET', `/collection/${probe._id}`)).item.access;
} finally {
  if (probe) {
    await call('DELETE', `/collection/${probe._id}`).catch(error => console.error('Cleanup:', error.message));
    // Second delete removes from Trash for good.
    for (const raindropId of created) await call('DELETE', `/raindrop/${raindropId}`).catch(() => {});
  }
}
console.log(JSON.stringify(report, null, 2));
await writeFile('output/raindrop/probe-report.json', JSON.stringify(report, null, 2));
