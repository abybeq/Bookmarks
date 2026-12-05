// In-memory stand-ins for chrome.bookmarks and Raindrop, used by the sync tests.
import type { BookmarksPort, FetchOptions, RemoteCollection, RemoteData, RemoteMarks, RemotePort, RemoteRaindrop } from '../src/sync/types';
import { RemoteNotFoundError } from '../src/sync/engine';

type Node = chrome.bookmarks.BookmarkTreeNode;

/** Behaves like chrome.bookmarks, including its same-folder move index rule. */
export class FakeBookmarks implements BookmarksPort {
  private nextId = 100;
  nodes = new Map<string, { id: string; parentId?: string; title: string; url?: string; children?: string[] }>();
  constructor() {
    this.nodes.set('0', { id: '0', title: '', children: ['1', '2'] });
    this.nodes.set('1', { id: '1', parentId: '0', title: 'Bookmarks bar', children: [] });
    this.nodes.set('2', { id: '2', parentId: '0', title: 'Other bookmarks', children: [] });
  }
  private build(id: string): Node {
    const raw = this.nodes.get(id)!;
    const parent = raw.parentId ? this.nodes.get(raw.parentId) : undefined;
    const node: Node = { id, title: raw.title, syncing: false } as Node;
    if (raw.parentId) { node.parentId = raw.parentId; node.index = parent!.children!.indexOf(id); }
    if (raw.url !== undefined) node.url = raw.url;
    if (raw.children) node.children = raw.children.map(child => this.build(child));
    return node;
  }
  async getTree() { return [this.build('0')]; }
  async create({ parentId, index, title, url }: { parentId: string; index?: number; title: string; url?: string }) {
    const parent = this.nodes.get(parentId);
    if (!parent?.children) throw new Error('No such folder');
    const id = String(this.nextId++);
    // Like Chrome, a bare domain gets a trailing slash.
    const tidy = url !== undefined && /^https?:\/\/[^/]+$/.test(url) ? url + '/' : url;
    this.nodes.set(id, { id, parentId, title, url: tidy, children: url === undefined ? [] : undefined });
    parent.children.splice(index ?? parent.children.length, 0, id);
    return this.build(id);
  }
  async update(id: string, changes: { title?: string; url?: string }) {
    const node = this.nodes.get(id);
    if (!node) throw new Error('No such node');
    if (changes.title !== undefined) node.title = changes.title;
    if (changes.url !== undefined) node.url = changes.url;
    return this.build(id);
  }
  async move(id: string, { parentId, index }: { parentId?: string; index?: number }) {
    const node = this.nodes.get(id)!;
    const from = this.nodes.get(node.parentId!)!;
    const to = this.nodes.get(parentId ?? node.parentId!)!;
    const oldIndex = from.children!.indexOf(id);
    from.children!.splice(oldIndex, 1);
    let target = index ?? to.children!.length;
    // Chrome counts the index before taking the item out of the same folder.
    if (from === to && index !== undefined && index > oldIndex) target--;
    to.children!.splice(target, 0, id);
    node.parentId = to.id;
    return this.build(id);
  }
  async remove(id: string) {
    const node = this.nodes.get(id)!;
    if (node.children?.length) throw new Error('Folder not empty');
    this.nodes.get(node.parentId!)!.children!.splice(this.nodes.get(node.parentId!)!.children!.indexOf(id), 1);
    this.nodes.delete(id);
  }
  async removeTree(id: string) {
    const node = this.nodes.get(id)!;
    for (const child of [...(node.children ?? [])]) await this.removeTree(child);
    node.children = [];
    await this.remove(id);
  }
  // Helpers for tests
  childrenOf(id: string) { return this.nodes.get(id)!.children!.map(child => this.nodes.get(child)!); }
  find(title: string) { return [...this.nodes.values()].find(node => node.title === title); }
  titles(id: string) { return this.childrenOf(id).map(node => node.title); }
  childIds(id: string) { return [...this.nodes.get(id)!.children!]; }
}

/** Behaves like the parts of Raindrop the engine uses. New raindrops land first, like order 0. */
export class FakeRaindrop implements RemotePort {
  private nextId = 1000;
  collections = new Map<number, RemoteCollection>();
  /** Child collection order per parent (null = root). */
  childOrder = new Map<number | null, number[]>();
  drops = new Map<number, RemoteRaindrop>();
  /** Manual link order per collection. */
  linkOrder = new Map<number, number[]>();
  trash: RemoteRaindrop[] = [];
  calls: string[] = [];
  /** Like Raindrop's markers: bumped on every bookmark change in a collection, and on any change at all. */
  versions = new Map<number, number>();
  userVersion = 0;
  /** Collections whose bookmarks the last fetchAll downloaded. */
  lastRead: number[] = [];
  touch(...collectionIds: number[]) {
    this.userVersion++;
    for (const id of collectionIds) this.versions.set(id, (this.versions.get(id) ?? 0) + 1);
  }
  constructor() {
    this.collections.set(-1, { id: -1, title: 'Unsorted', parentId: null, readOnly: false });
    this.childOrder.set(null, [-1]);
    this.linkOrder.set(-1, []);
  }
  addCollection(title: string, parentId: number | null = null, readOnly = false) {
    const id = this.nextId++;
    this.collections.set(id, { id, title, parentId, readOnly });
    this.childOrder.set(parentId, [...(this.childOrder.get(parentId) ?? []), id]);
    this.linkOrder.set(id, []);
    return id;
  }
  addDrop(collectionId: number, title: string, link: string) {
    const id = this.nextId++;
    this.drops.set(id, { id, title, link, collectionId });
    this.linkOrder.get(collectionId)!.push(id);
    this.touch(collectionId);
    return id;
  }
  async fetchAll(options: FetchOptions = {}): Promise<RemoteData> {
    this.calls.push('fetchAll');
    const collections: RemoteCollection[] = [];
    const walk = (parent: number | null) => {
      for (const id of this.childOrder.get(parent) ?? []) { collections.push({ ...this.collections.get(id)! }); walk(id); }
    };
    walk(null);
    const marks: RemoteMarks = { user: String(this.userVersion), collections: {}, fullAt: 0 };
    for (const col of collections) if (col.id !== -1) marks.collections[col.id] = String(this.versions.get(col.id) ?? 0);
    const raindrops = new Map<number, RemoteRaindrop[]>();
    this.lastRead = [];
    for (const col of collections) {
      const cached = options.since && !col.readOnly ? options.cached?.(col.id) : undefined;
      const same = col.id === -1 ? options.since?.user === marks.user : options.since?.collections[col.id] === marks.collections[col.id];
      if (cached && same) { raindrops.set(col.id, cached); continue; }
      this.lastRead.push(col.id);
      raindrops.set(col.id, (this.linkOrder.get(col.id) ?? []).map(id => ({ ...this.drops.get(id)! })));
    }
    return { collections, raindrops, marks, read: this.lastRead };
  }
  async createCollection({ title, parentId }: { title: string; parentId: number | null }) {
    this.calls.push(`createCollection ${title}`);
    return { ...this.collections.get(this.addCollection(title, parentId))! };
  }
  async updateCollection(id: number, changes: { title?: string; parentId?: number | null }) {
    this.calls.push(`updateCollection ${id}`);
    const col = this.collections.get(id);
    if (!col) throw new RemoteNotFoundError('gone');
    if (changes.title !== undefined) col.title = changes.title;
    if (changes.parentId !== undefined && changes.parentId !== col.parentId) {
      this.childOrder.set(col.parentId, this.childOrder.get(col.parentId)!.filter(other => other !== id));
      col.parentId = changes.parentId;
      this.childOrder.set(col.parentId, [...(this.childOrder.get(col.parentId) ?? []), id]);
    }
    return { ...col };
  }
  async deleteCollection(id: number) {
    this.calls.push(`deleteCollection ${id}`);
    const col = this.collections.get(id);
    if (!col) throw new RemoteNotFoundError('gone');
    for (const child of [...(this.childOrder.get(id) ?? [])]) await this.deleteCollection(child);
    for (const dropId of this.linkOrder.get(id) ?? []) { this.trash.push(this.drops.get(dropId)!); this.drops.delete(dropId); }
    this.childOrder.set(col.parentId, this.childOrder.get(col.parentId)!.filter(other => other !== id));
    this.collections.delete(id);
    this.linkOrder.delete(id);
    this.touch();
  }
  async reorderCollections(parentId: number, orderedIds: number[]) {
    this.calls.push(`reorderCollections ${parentId}`);
    const current = this.childOrder.get(parentId) ?? [];
    this.childOrder.set(parentId, [...orderedIds.filter(id => current.includes(id)), ...current.filter(id => !orderedIds.includes(id))]);
  }
  async createRaindrops(items: { title: string; link: string; collectionId: number }[]) {
    this.calls.push(`createRaindrops ${items.length}`);
    return items.map(item => {
      const id = this.nextId++;
      const drop = { id, title: item.title, link: item.link, collectionId: item.collectionId };
      this.drops.set(id, drop);
      this.linkOrder.get(item.collectionId)!.unshift(id);
      this.touch(item.collectionId);
      return { ...drop };
    });
  }
  async updateRaindrop(id: number, changes: { title?: string; link?: string; collectionId?: number; order?: number }) {
    this.calls.push(`updateRaindrop ${id}${changes.order !== undefined ? ' order' : ''}`);
    // Like Raindrop, moving a trashed item to a collection takes it out of Trash.
    const trashed = this.trash.findIndex(item => item.id === id);
    if (!this.drops.has(id) && trashed >= 0 && changes.collectionId !== undefined && this.collections.has(changes.collectionId)) {
      const [item] = this.trash.splice(trashed, 1);
      this.drops.set(id, item);
      item.collectionId = changes.collectionId;
      this.linkOrder.get(item.collectionId)!.unshift(id);
    }
    const drop = this.drops.get(id);
    if (!drop) throw new RemoteNotFoundError('gone');
    this.touch(drop.collectionId, ...(changes.collectionId !== undefined ? [changes.collectionId] : []));
    if (changes.title !== undefined) drop.title = changes.title;
    if (changes.link !== undefined) drop.link = changes.link;
    if (changes.collectionId !== undefined && changes.collectionId !== drop.collectionId) {
      this.linkOrder.set(drop.collectionId, this.linkOrder.get(drop.collectionId)!.filter(other => other !== id));
      drop.collectionId = changes.collectionId;
      this.linkOrder.get(drop.collectionId)!.unshift(id);
    }
    if (changes.order !== undefined) {
      const list = this.linkOrder.get(drop.collectionId)!.filter(other => other !== id);
      list.splice(changes.order, 0, id);
      this.linkOrder.set(drop.collectionId, list);
      this.touch(drop.collectionId);
    }
    return { ...drop };
  }
  async deleteRaindrop(id: number) {
    this.calls.push(`deleteRaindrop ${id}`);
    const drop = this.drops.get(id);
    if (!drop) throw new RemoteNotFoundError('gone');
    this.linkOrder.set(drop.collectionId, this.linkOrder.get(drop.collectionId)!.filter(other => other !== id));
    this.drops.delete(id);
    this.trash.push(drop);
    this.touch(drop.collectionId);
  }
  async deleteRaindrops(ids: number[]) {
    this.calls.push(`deleteRaindrops ${ids.length}`);
    for (const id of ids) {
      const drop = this.drops.get(id);
      if (!drop) continue; // Raindrop skips missing ones
      this.linkOrder.set(drop.collectionId, this.linkOrder.get(drop.collectionId)!.filter(other => other !== id));
      this.drops.delete(id);
      this.trash.push(drop);
      this.touch(drop.collectionId);
    }
  }
  async moveRaindrops(ids: number[], collectionId: number) {
    this.calls.push(`moveRaindrops ${ids.length} ${collectionId}`);
    for (const id of ids) {
      const drop = this.drops.get(id);
      if (!drop || drop.collectionId === collectionId) continue;
      this.linkOrder.set(drop.collectionId, this.linkOrder.get(drop.collectionId)!.filter(other => other !== id));
      this.touch(drop.collectionId, collectionId);
      drop.collectionId = collectionId;
      this.linkOrder.get(collectionId)!.unshift(id);
    }
  }
  async fetchOrder(collectionId: number) {
    this.calls.push(`fetchOrder ${collectionId}`);
    return [...(this.linkOrder.get(collectionId) ?? [])];
  }
  // Helpers for tests
  titlesIn(collectionId: number) { return (this.linkOrder.get(collectionId) ?? []).map(id => this.drops.get(id)!.title); }
  childTitles(parentId: number | null) { return (this.childOrder.get(parentId) ?? []).map(id => this.collections.get(id)!.title); }
  findCollection(title: string) { return [...this.collections.values()].find(col => col.title === title); }
}
