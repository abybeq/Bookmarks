import { beforeEach, describe, expect, it } from 'vitest';
import { reconcile, unlinkFolder, renameLocalIds } from '../src/sync/engine';
import { planMoves, fillSlots } from '../src/sync/order';
import { emptySyncState, type SyncState } from '../src/sync/types';
import { FakeBookmarks, FakeRaindrop } from './sync-fakes';

const ROOT = '2';
let local: FakeBookmarks;
let remote: FakeRaindrop;
let state: SyncState;

async function sync(mode: 'full' | 'push' = 'full', allowLargeDeletion = false) {
  return reconcile({ local, remote, state, rootFolderId: ROOT, mode, allowLargeDeletion });
}
const folder = (title: string) => local.find(title)!;
const linkedIds = () => state.roots;

beforeEach(() => {
  local = new FakeBookmarks();
  remote = new FakeRaindrop();
  state = emptySyncState();
});

describe('connecting', () => {
  beforeEach(async () => {
    const design = remote.addCollection('Design');
    const icons = remote.addCollection('Icons', design);
    remote.addCollection('Reading');
    remote.addDrop(design, 'Figma', 'https://figma.com');
    remote.addDrop(design, 'Dribbble', 'https://dribbble.com/shots');
    remote.addDrop(icons, 'Lucide', 'https://lucide.dev/icons');
    remote.addDrop(-1, 'Later', 'https://later.example/a');
    // A local folder with the same name stays separate.
    const mine = await local.create({ parentId: ROOT, title: 'Design' });
    await local.create({ parentId: mine.id, title: 'Mine', url: 'https://mine.example/' });
  });

  it('adds every collection as its own root folder, without merging', async () => {
    await sync();
    expect(local.titles(ROOT)).toEqual(['Design', 'Unsorted', 'Design', 'Reading']);
    const [mine, , linked] = local.childrenOf(ROOT);
    expect(local.titles(mine.id)).toEqual(['Mine']);
    expect(local.titles(linked.id)).toEqual(['Icons', 'Figma', 'Dribbble']);
    expect(local.titles(local.find('Icons')!.id)).toEqual(['Lucide']);
    expect(local.titles(local.find('Unsorted')!.id)).toEqual(['Later']);
    expect(linkedIds()).not.toContain(mine.id);
    expect(linkedIds()).toHaveLength(3);
  });

  it('writes nothing on the next sync, even when Chrome tidied a URL', async () => {
    await sync();
    expect(local.find('Figma')!.url).toBe('https://figma.com/');
    remote.calls = [];
    const result = await sync();
    expect(result.writes).toBe(0);
    expect(remote.calls).toEqual(['fetchAll']);
  });
});

describe('editing after connect', () => {
  let design: number;
  beforeEach(async () => {
    design = remote.addCollection('Design');
    remote.addDrop(design, 'A', 'https://a.example/1');
    remote.addDrop(design, 'B', 'https://b.example/1');
    remote.addDrop(design, 'C', 'https://c.example/1');
    await sync();
    remote.calls = [];
  });

  it('sends a browser rename right away', async () => {
    await local.update(folder('A').id, { title: 'A renamed' });
    await sync('push');
    expect(remote.titlesIn(design)).toEqual(['A renamed', 'B', 'C']);
    expect(remote.calls).not.toContain('fetchAll');
    expect((await sync()).writes).toBe(0);
  });

  it('lets Raindrop win when both sides renamed the same bookmark', async () => {
    await local.update(folder('A').id, { title: 'browser' });
    const id = [...remote.drops.values()].find(drop => drop.title === 'A')!.id;
    remote.drops.get(id)!.title = 'raindrop';
    await sync();
    expect(local.find('raindrop')).toBeTruthy();
    expect(remote.drops.get(id)!.title).toBe('raindrop');
  });

  it('merges edits of different fields', async () => {
    await local.update(folder('A').id, { url: 'https://a.example/new' });
    const id = [...remote.drops.values()].find(drop => drop.title === 'A')!.id;
    remote.drops.get(id)!.title = 'A from Raindrop';
    await sync();
    expect(remote.drops.get(id)).toMatchObject({ title: 'A from Raindrop', link: 'https://a.example/new' });
    expect(local.find('A from Raindrop')!.url).toBe('https://a.example/new');
  });

  it('sends a browser deletion to Raindrop Trash', async () => {
    await local.remove(folder('B').id);
    await sync('push');
    expect(remote.titlesIn(design)).toEqual(['A', 'C']);
    expect(remote.trash.map(drop => drop.title)).toEqual(['B']);
  });

  it('deletes the browser folder when the collection is deleted in Raindrop', async () => {
    await remote.deleteCollection(design);
    await sync();
    expect(local.find('Design')).toBeUndefined();
    expect(linkedIds()).toEqual([folder('Unsorted').id]);
  });

  it('moves one item in Raindrop for one dragged link', async () => {
    const parent = folder('Design').id;
    await local.move(folder('A').id, { parentId: parent, index: 3 });
    expect(local.titles(parent)).toEqual(['B', 'C', 'A']);
    await sync('push');
    expect(remote.titlesIn(design)).toEqual(['B', 'C', 'A']);
    expect(remote.calls.filter(call => call.endsWith('order'))).toHaveLength(1);
  });

  it('applies a Raindrop reorder and keeps the browser mix of folders and links', async () => {
    const parent = folder('Design').id;
    const sub = await local.create({ parentId: parent, index: 1, title: 'Sub' });
    await sync('push');
    expect(local.titles(parent)).toEqual(['A', 'Sub', 'B', 'C']);
    remote.linkOrder.set(design, [...remote.linkOrder.get(design)!].reverse());
    await sync();
    expect(local.titles(parent)).toEqual(['C', 'Sub', 'B', 'A']);
    expect(local.nodes.get(sub.id)!.parentId).toBe(parent);
  });

  it('moves a bookmark between Raindrop folders', async () => {
    const reading = remote.addCollection('Reading');
    await sync();
    await local.move(folder('A').id, { parentId: folder('Reading').id });
    await sync('push');
    expect(remote.titlesIn(reading)).toEqual(['A']);
    expect(remote.titlesIn(design)).toEqual(['B', 'C']);
  });

  it('treats a move out of Raindrop folders as a deletion there', async () => {
    await local.move(folder('A').id, { parentId: ROOT });
    await sync('push');
    expect(remote.titlesIn(design)).toEqual(['B', 'C']);
    expect(remote.trash.map(drop => drop.title)).toEqual(['A']);
    expect(local.titles(ROOT)).toContain('A');
  });

  it('uploads a bookmark moved in from a local folder, at its place', async () => {
    const plain = await local.create({ parentId: ROOT, title: 'Plain' });
    const x = await local.create({ parentId: plain.id, title: 'X', url: 'https://x.example/' });
    await local.move(x.id, { parentId: folder('Design').id, index: 1 });
    await sync('push');
    expect(remote.titlesIn(design)).toEqual(['A', 'X', 'B', 'C']);
  });

  it('does not sync bookmarks at the root', async () => {
    await local.create({ parentId: ROOT, title: 'Loose', url: 'https://loose.example/' });
    await sync();
    expect([...remote.drops.values()].map(drop => drop.title)).not.toContain('Loose');
  });

  it('asks before deleting more than 50 bookmarks', async () => {
    for (let i = 0; i < 60; i++) remote.addDrop(design, `N${i}`, `https://n.example/${i}`);
    await sync();
    expect(local.childrenOf(folder('Design').id)).toHaveLength(63);
    for (let i = 0; i < 60; i++) {
      const id = [...remote.drops.values()].find(drop => drop.title === `N${i}`)!.id;
      await remote.deleteRaindrop(id);
    }
    const asked = await sync();
    expect(asked.outcome).toBe('needs-confirm');
    expect(asked.pendingDeletion).toEqual({ inBrowser: 60, inRaindrop: 0 });
    expect(local.childrenOf(folder('Design').id)).toHaveLength(63);
    const confirmed = await sync('full', true);
    expect(confirmed.outcome).toBe('done');
    expect(local.titles(folder('Design').id)).toEqual(['A', 'B', 'C']);
  });
});

describe('linking and unlinking folders', () => {
  it('adds a local folder to Raindrop with its content and order', async () => {
    await sync(); // connect first: brings in Unsorted
    const work = await local.create({ parentId: ROOT, title: 'Work' });
    await local.create({ parentId: work.id, title: 'One', url: 'https://one.example/' });
    const sub = await local.create({ parentId: work.id, title: 'Sub' });
    await local.create({ parentId: work.id, title: 'Two', url: 'https://two.example/' });
    await local.create({ parentId: sub.id, title: 'Deep', url: 'https://deep.example/' });
    await local.create({ parentId: work.id, title: 'Three', url: 'https://three.example/' });
    state.roots.push(work.id);
    await sync('push');
    const col = remote.findCollection('Work')!;
    expect(remote.titlesIn(col.id)).toEqual(['One', 'Two', 'Three']);
    expect(remote.childTitles(col.id)).toEqual(['Sub']);
    expect(remote.titlesIn(remote.findCollection('Sub')!.id)).toEqual(['Deep']);
    remote.calls = [];
    const again = await sync();
    expect(remote.calls).toEqual(['fetchAll']);
    expect(again.writes).toBe(0);
  });

  it('shows a collection again on the next sync after its folder was unlinked', async () => {
    // The background deletes the collection when a folder leaves the synced
    // group. If that delete did not happen, the collection is still shown:
    // every Raindrop collection has a folder.
    const design = remote.addCollection('Design');
    remote.addDrop(design, 'A', 'https://a.example/');
    await sync();
    unlinkFolder(state, folder('Design').id);
    await sync();
    expect(local.titles(ROOT)).toEqual(['Unsorted', 'Design', 'Design']);
    expect(remote.titlesIn(design)).toEqual(['A']);
  });

  it('does not upload an unlinked folder again', async () => {
    const design = remote.addCollection('Design');
    remote.addDrop(design, 'A', 'https://a.example/');
    await sync();
    const id = folder('Design').id;
    unlinkFolder(state, id);
    await remote.deleteCollection(design); // what the background does
    await sync();
    expect(local.titles(ROOT)).toEqual(['Unsorted', 'Design']);
    expect(local.titles(id)).toEqual(['A']);
    expect([...remote.collections.values()].map(col => col.title)).not.toContain('Design');
  });

  it('reverts browser edits inside a read-only collection', async () => {
    const shared = remote.addCollection('Shared', null, true);
    remote.addDrop(shared, 'A', 'https://a.example/');
    await sync();
    await local.update(folder('A').id, { title: 'mine' });
    await sync();
    expect(local.find('A')).toBeTruthy();
    expect(remote.titlesIn(shared)).toEqual(['A']);
  });

  it('sends a subfolder dragged out of Raindrop to Trash', async () => {
    const design = remote.addCollection('Design');
    const icons = remote.addCollection('Icons', design);
    remote.addDrop(icons, 'Lucide', 'https://lucide.dev/');
    await sync();
    const plain = await local.create({ parentId: ROOT, title: 'Plain' });
    await local.move(folder('Icons').id, { parentId: plain.id });
    await sync('push');
    expect(remote.collections.has(icons)).toBe(false);
    expect(remote.trash.map(drop => drop.title)).toEqual(['Lucide']);
    expect(local.titles(folder('Icons').id)).toEqual(['Lucide']);
  });

  it('deletes the collection of a top-level folder dragged into a local folder', async () => {
    const design = remote.addCollection('Design');
    remote.addDrop(design, 'A', 'https://a.example/');
    await sync();
    const plain = await local.create({ parentId: ROOT, title: 'Plain' });
    await local.move(folder('Design').id, { parentId: plain.id });
    await sync('push');
    expect(remote.collections.has(design)).toBe(false);
    expect(remote.trash.map(drop => drop.title)).toEqual(['A']);
    expect(local.titles(plain.id)).toEqual(['Design']);
    expect(local.titles(folder('Design').id)).toEqual(['A']);
    expect(linkedIds()).not.toContain(folder('Design').id);
  });

  it('asks before a moved top-level folder sends more than 50 bookmarks to Trash', async () => {
    const big = remote.addCollection('Big');
    for (let i = 0; i < 60; i++) remote.addDrop(big, `B${i}`, `https://b.example/${i}`);
    await sync();
    const plain = await local.create({ parentId: ROOT, title: 'Plain' });
    await local.move(folder('Big').id, { parentId: plain.id });
    const result = await sync();
    expect(result.outcome).toBe('needs-confirm');
    expect(remote.collections.has(big)).toBe(true);
  });

  it('turns a subfolder dragged to the root into a root collection', async () => {
    const design = remote.addCollection('Design');
    const icons = remote.addCollection('Icons', design);
    await sync();
    await local.move(folder('Icons').id, { parentId: ROOT });
    await sync('push');
    expect(remote.collections.get(icons)!.parentId).toBeNull();
    expect(linkedIds()).toContain(folder('Icons').id);
  });
});

describe('undo', () => {
  // What the page's Undo does: recreate the deleted items (new browser ids)
  // and tell sync which old id became which new one.
  async function recreate(parentId: string, items: { title: string; url?: string; children?: { title: string; url: string }[] }[]) {
    const pairs: [string, string][] = [];
    const made: string[] = [];
    for (const item of items) {
      const node = await local.create({ parentId, title: item.title, url: item.url });
      made.push(node.id);
      for (const child of item.children ?? []) await local.create({ parentId: node.id, title: child.title, url: child.url });
    }
    return { pairs, made };
  }

  it('brings a deleted bookmark back from Raindrop Trash, keeping its Raindrop item', async () => {
    const design = remote.addCollection('Design');
    const a = remote.addDrop(design, 'A', 'https://a.example/');
    remote.addDrop(design, 'B', 'https://b.example/');
    await sync();
    const oldA = folder('A');
    await local.remove(oldA.id);
    await sync('push');
    expect(remote.titlesIn(design)).toEqual(['B']);
    // Undo: same place, new browser id.
    const restored = await local.create({ parentId: folder('Design').id, title: 'A', url: 'https://a.example/', index: 0 });
    renameLocalIds(state, [[oldA.id, restored.id]]);
    remote.calls = [];
    await sync('push');
    expect(remote.calls.some(call => call.startsWith('createRaindrops'))).toBe(false);
    expect(remote.drops.get(a)?.collectionId).toBe(design);
    expect(remote.titlesIn(design)).toEqual(['A', 'B']);
  });

  it('changes nothing in Raindrop when Undo comes before the deletion was synced', async () => {
    const design = remote.addCollection('Design');
    remote.addDrop(design, 'A', 'https://a.example/');
    await sync();
    const oldA = folder('A');
    await local.remove(oldA.id);
    const restored = await local.create({ parentId: folder('Design').id, title: 'A', url: 'https://a.example/', index: 0 });
    renameLocalIds(state, [[oldA.id, restored.id]]);
    remote.calls = [];
    await sync('push');
    expect(remote.calls).toEqual([]);
    expect(remote.titlesIn(design)).toEqual(['A']);
  });

  it('brings a deleted synced folder back into the synced group with the same Raindrop items', async () => {
    const design = remote.addCollection('Design');
    const a = remote.addDrop(design, 'A', 'https://a.example/');
    const b = remote.addDrop(design, 'B', 'https://b.example/');
    await sync();
    const old = folder('Design');
    const oldIds = local.childIds(old.id);
    await local.removeTree(old.id);
    await sync('push');
    expect(remote.collections.has(design)).toBe(false);
    const { made } = await recreate(ROOT, [{ title: 'Design', children: [{ title: 'A', url: 'https://a.example/' }, { title: 'B', url: 'https://b.example/' }] }]);
    const newIds = local.childIds(made[0]);
    renameLocalIds(state, [[old.id, made[0]], [oldIds[0], newIds[0]], [oldIds[1], newIds[1]]]);
    state.roots.push(made[0]); // the page asks to link it again
    remote.calls = [];
    await sync('push');
    const col = remote.findCollection('Design')!;
    expect(remote.calls.some(call => call.startsWith('createRaindrops'))).toBe(false);
    expect(remote.titlesIn(col.id)).toEqual(['A', 'B']);
    expect([remote.drops.get(a)?.collectionId, remote.drops.get(b)?.collectionId]).toEqual([col.id, col.id]);
  });

  it('brings back the same items when a folder that stopped syncing goes back up', async () => {
    const design = remote.addCollection('Design');
    const a = remote.addDrop(design, 'A', 'https://a.example/');
    await sync();
    const id = folder('Design').id;
    // What the background does on "Stop syncing".
    await remote.deleteCollection(design);
    unlinkFolder(state, id, Date.now());
    await sync();
    // Undo of the move: the folder is linked again.
    state.roots.push(id);
    await sync('push');
    const col = remote.findCollection('Design')!;
    expect(remote.drops.get(a)?.collectionId).toBe(col.id);
    expect(remote.titlesIn(col.id)).toEqual(['A']);
  });

  it('forgets Trash after ten minutes and uploads a copy instead', async () => {
    const design = remote.addCollection('Design');
    remote.addDrop(design, 'A', 'https://a.example/');
    await sync();
    const oldA = folder('A');
    await local.remove(oldA.id);
    await sync('push');
    const restored = await local.create({ parentId: folder('Design').id, title: 'A', url: 'https://a.example/', index: 0 });
    renameLocalIds(state, [[oldA.id, restored.id]]);
    await reconcile({ local, remote, state, rootFolderId: ROOT, mode: 'push', now: Date.now() + 11 * 60_000 });
    expect(remote.calls.some(call => call.startsWith('createRaindrops'))).toBe(true);
  });
});

describe('order helpers', () => {
  it('plans moves that always reach the target order', () => {
    const apply = (list: number[], moves: { id: number; index: number }[]) => {
      const result = list.slice();
      for (const move of moves) { result.splice(result.indexOf(move.id), 1); result.splice(move.index, 0, move.id); }
      return result;
    };
    let seed = 7;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let round = 0; round < 500; round++) {
      const size = 1 + Math.floor(random() * 12);
      const current = Array.from({ length: size }, (_, i) => i);
      const target = current.slice().sort(() => random() - 0.5);
      const forced = new Set(current.filter(() => random() < 0.2));
      expect(apply(current, planMoves(current, target, forced))).toEqual(target);
    }
    expect(planMoves([1, 2, 3, 4, 5], [2, 3, 4, 5, 1])).toHaveLength(1);
  });

  it('fills only the slots of one kind', () => {
    expect(fillSlots(['a', 'F', 'b', 'c'], id => id !== 'F', ['c', 'b', 'a'])).toEqual(['c', 'F', 'b', 'a']);
  });
});

describe('speed', () => {
  let design: number;
  let reading: number;
  const quick = (now = Date.now()) => reconcile({ local, remote, state, rootFolderId: ROOT, mode: 'full', quick: true, now });
  beforeEach(async () => {
    design = remote.addCollection('Design');
    reading = remote.addCollection('Reading');
    for (const name of ['A', 'B', 'C']) remote.addDrop(design, name, `https://${name.toLowerCase()}.example/`);
    remote.addDrop(reading, 'R', 'https://r.example/');
    await sync();
    remote.calls = [];
  });

  it('skips collections that did not change in Raindrop', async () => {
    const result = await quick();
    expect(result.writes).toBe(0);
    expect(remote.lastRead).toEqual([]);
  });

  it('downloads only the collection that changed, and applies the change', async () => {
    const id = remote.linkOrder.get(reading)![0];
    await remote.updateRaindrop(id, { title: 'R renamed' });
    await quick();
    // Unsorted has no marker of its own, so any change in the account reads it too.
    expect(remote.lastRead).toEqual([-1, reading]);
    expect(local.find('R renamed')).toBeTruthy();
  });

  it('reads Unsorted again after any change in the account', async () => {
    await remote.updateRaindrop(remote.linkOrder.get(design)![0], { title: 'A2' });
    await quick();
    expect(remote.lastRead.sort()).toEqual([-1, design].sort());
  });

  it('reads the collections it wrote to once more on the next quick run', async () => {
    await local.update(folder('A').id, { title: 'A from browser' });
    await sync('push');
    await quick();
    expect(remote.lastRead).toContain(design);
    expect(remote.lastRead).not.toContain(reading);
    await quick();
    expect(remote.lastRead).toEqual([]);
  });

  it('downloads everything once the last full download is an hour old', async () => {
    await quick();
    await quick(Date.now() + 61 * 60_000);
    expect(remote.lastRead.length).toBe(3); // Unsorted, Design, Reading
  });

  it('sends many deletions in one request', async () => {
    for (const name of ['A', 'B', 'C']) await local.remove(folder(name).id);
    await sync('push');
    expect(remote.calls.filter(call => call.startsWith('delete'))).toEqual(['deleteRaindrops 3']);
    expect(remote.titlesIn(design)).toEqual([]);
    expect(remote.trash.map(drop => drop.title).sort()).toEqual(['A', 'B', 'C']);
  });

  it('sends many moves to one folder in one request', async () => {
    const target = folder('Reading').id;
    for (const name of ['A', 'B']) await local.move(folder(name).id, { parentId: target });
    await sync('push');
    expect(remote.calls.filter(call => call.startsWith('move') || call.startsWith('updateRaindrop') && !call.endsWith('order'))).toEqual([`moveRaindrops 2 ${reading}`]);
    expect(remote.titlesIn(reading).sort()).toEqual(['A', 'B', 'R']);
    expect(local.titles(target)).toEqual(remote.titlesIn(reading));
    expect((await sync()).writes).toBe(0);
  });
});
