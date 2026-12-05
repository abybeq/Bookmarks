// ============================================
// RAINDROP SYNC: HTTP CLIENT
// Talks to https://api.raindrop.io/rest/v1. Raindrop allows 120 requests a
// minute per user; the client paces itself under that and waits when told to.
// API notes: developer.raindrop.io (collections/methods, raindrops/single,
// raindrops/multiple, collections/nested-structure).
// ============================================
import type { FetchOptions, RemoteCollection, RemoteData, RemoteMarks, RemotePort, RemoteRaindrop } from './types';
import { UNSORTED_ID } from './types';
import { RemoteNotFoundError } from './engine';

export const RAINDROP_API = 'https://api.raindrop.io/rest/v1';
const PAGE_SIZE = 50; // Raindrop's maximum
const REQUESTS_PER_MINUTE = 110; // a little under the 120 limit
// Requests in flight at once. A live test (2026-12-05) showed 6 parallel
// requests answer in about the time of one, so reading 30 collections takes
// about 5 round trips instead of 30.
const PARALLEL_REQUESTS = 6;
// Raindrop takes up to 100 bookmarks in one create, move or delete request.
const BATCH_SIZE = 100;

/** The token was refused and could not be renewed. The user must sign in again. */
export class RaindropAuthError extends Error {}

interface ApiCollection {
  _id: number; title: string; parent?: { $id: number } | null; sort?: number;
  access?: { level?: number }; count?: number; lastAction?: string; lastUpdate?: string;
}
interface ApiRaindrop {
  _id: number; title: string; link: string; collection?: { $id: number }; collectionId?: number;
  /** Manual position: a larger value comes first in the collection. */
  sort?: number;
}
/** A page of bookmarks. `count` is the total in the whole list. */
interface ApiPage { items: ApiRaindrop[]; count?: number }

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export interface TokenSource {
  /** Current access token. */
  get(): Promise<string | null>;
  /** Called after a 401. Returns a new token or null when renewal failed. */
  renew(): Promise<string | null>;
}

export class RaindropApi implements RemotePort {
  private sent: number[] = [];
  private active = 0;
  private queue: (() => void)[] = [];
  constructor(private tokens: TokenSource) {}

  /** Waits for one of the PARALLEL_REQUESTS slots. */
  private async slot() {
    if (this.active < PARALLEL_REQUESTS) { this.active++; return; }
    // The slot is handed over directly by release(), so the count stays the same.
    await new Promise<void>(resolve => this.queue.push(resolve));
  }
  private release() {
    const next = this.queue.shift();
    if (next) next(); else this.active--;
  }

  /** Waits until another request fits under the per-minute limit. */
  private async pace() {
    for (;;) {
      const now = Date.now();
      this.sent = this.sent.filter(time => now - time < 60_000);
      if (this.sent.length < REQUESTS_PER_MINUTE) { this.sent.push(now); return; }
      await sleep(60_000 - (now - this.sent[0]) + 50);
    }
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    await this.slot();
    try { return await this.send<T>(method, path, body); } finally { this.release(); }
  }

  private async send<T>(method: string, path: string, body?: unknown, attempt = 0, renewed = false): Promise<T> {
    let token = await this.tokens.get();
    if (!token) throw new RaindropAuthError('Not signed in');
    await this.pace();
    let response: Response;
    try {
      response = await fetch(RAINDROP_API + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        // A service worker request must finish within 30 seconds.
        signal: AbortSignal.timeout(25_000)
      });
    } catch (error) {
      if (attempt < 2) { await sleep(1000 * (attempt + 1)); return this.send(method, path, body, attempt + 1, renewed); }
      throw error;
    }
    if (response.status === 401) {
      if (renewed) throw new RaindropAuthError('Raindrop refused the token');
      token = await this.tokens.renew();
      if (!token) throw new RaindropAuthError('Raindrop refused the token');
      return this.send(method, path, body, attempt, true);
    }
    if (response.status === 429 && attempt < 5) {
      const reset = Number(response.headers.get('X-RateLimit-Reset'));
      const retryAfter = Number(response.headers.get('Retry-After'));
      const wait = retryAfter > 0 ? retryAfter * 1000 : reset > 0 ? Math.max(1000, reset * 1000 - Date.now()) : 5000 * (attempt + 1);
      await sleep(Math.min(wait, 60_000));
      return this.send(method, path, body, attempt + 1, renewed);
    }
    if (response.status >= 500 && attempt < 3) {
      await sleep(1000 * 2 ** attempt);
      return this.send(method, path, body, attempt + 1, renewed);
    }
    if (response.status === 404) throw new RemoteNotFoundError(`${method} ${path}: not found`);
    const data = await response.json().catch(() => null) as ({ result?: boolean; errorMessage?: string } & T) | null;
    if (!response.ok || !data || data.result === false) {
      throw new Error(`Raindrop ${method} ${path} failed: ${response.status} ${data?.errorMessage ?? ''}`.trim());
    }
    return data;
  }

  // ---------- Reading ----------

  /**
   * Downloads collections and their bookmarks. With `options.since`, only
   * collections whose Raindrop markers changed are downloaded; the rest come
   * from `options.cached` (see RemoteMarks for why that is safe).
   */
  async fetchAll(options: FetchOptions = {}): Promise<RemoteData> {
    const [user, roots, children, stats] = await Promise.all([
      this.request<{ user: { lastUpdate?: string; groups?: { sort?: number; collections?: number[] }[] } }>('GET', '/user'),
      this.request<{ items: ApiCollection[] }>('GET', '/collections'),
      this.request<{ items: ApiCollection[] }>('GET', '/collections/childrens'),
      this.request<{ items: { _id: number; count: number }[] }>('GET', '/user/stats')
    ]);
    // Root order lives in the user's sidebar groups; child order in each child's `sort`.
    const groupOrder = (user.user.groups ?? []).slice().sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
      .flatMap(group => group.collections ?? []);
    const rank = new Map(groupOrder.map((id, index) => [id, index]));
    const toCollection = (item: ApiCollection): RemoteCollection => ({
      id: item._id, title: item.title, parentId: item.parent?.$id ?? null,
      // Access levels: 1 and 2 can only read, 3 can write, 4 is the owner.
      readOnly: (item.access?.level ?? 4) < 3
    });
    // A new account has no groups yet; roots missing from groups keep their `sort` order.
    const rootList = roots.items.slice().sort((a, b) =>
      ((rank.get(a._id) ?? Infinity) - (rank.get(b._id) ?? Infinity)) || compareChildren(a, b));
    // The "childrens" list repeats some root collections (seen live 2026-12-05);
    // listing them twice would read their bookmarks twice.
    const rootIds = new Set(roots.items.map(item => item._id));
    const childList = children.items.filter(item => !rootIds.has(item._id)).sort(compareChildren);
    const collections: RemoteCollection[] = [
      { id: UNSORTED_ID, title: 'Unsorted', parentId: null, readOnly: false },
      ...rootList.map(toCollection),
      ...childList.map(toCollection)
    ];

    // ---------- Which collections to download ----------
    const apiById = new Map([...roots.items, ...children.items].map(item => [item._id, item]));
    const statCount = (id: number) => stats.items.find(item => item._id === id)?.count;
    const marks: RemoteMarks = { user: user.user.lastUpdate ?? '', collections: {}, fullAt: 0 };
    for (const item of apiById.values()) marks.collections[item._id] = `${item.lastAction ?? ''}|${item.lastUpdate ?? ''}|${item.count ?? ''}`;
    // Only this account's own collections are trusted to the markers. A shared
    // one may be changed by its owner, so it is always read.
    const owned = (id: number) => id === UNSORTED_ID || (apiById.get(id)?.access?.level ?? 4) >= 4;
    const countOf = (id: number) => id === UNSORTED_ID ? statCount(UNSORTED_ID) : apiById.get(id)?.count;
    const raindrops = new Map<number, RemoteRaindrop[]>();
    const since = options.since;
    for (const col of collections) {
      if (!since || !owned(col.id)) continue;
      const cached = options.cached?.(col.id);
      if (!cached) continue;
      const same = col.id === UNSORTED_ID ? since.user !== '' && since.user === marks.user
        : marks.collections[col.id] !== '||' && since.collections[col.id] === marks.collections[col.id];
      if (same) raindrops.set(col.id, cached);
    }
    const needed = collections.filter(col => !raindrops.has(col.id));

    // ---------- One read for everything, when that takes fewer requests ----------
    // /raindrops/0 lists every bookmark of the account (not Trash) with its
    // collection and manual position, so it can replace many small reads. A
    // live test showed sorting by `sort` gives the same order as reading the
    // collection itself. A collection whose bookmarks do not add up to its
    // count is read on its own, so a stale count never loses a bookmark.
    const ownNeeded = needed.filter(col => owned(col.id));
    const pages = (count: number | undefined) => Math.max(1, Math.ceil((count ?? PAGE_SIZE) / PAGE_SIZE));
    const separateCost = ownNeeded.reduce((sum, col) => sum + pages(countOf(col.id)), 0);
    const total = statCount(0);
    if (ownNeeded.length > 1 && total !== undefined && pages(total) < separateCost) {
      const everything = await this.readPages('/raindrops/0?', total);
      const byCollection = new Map<number, ApiRaindrop[]>();
      for (const item of everything) {
        const id = item.collection?.$id ?? item.collectionId;
        if (id === undefined) continue;
        const list = byCollection.get(id) ?? [];
        list.push(item);
        byCollection.set(id, list);
      }
      for (const col of ownNeeded) {
        const list = byCollection.get(col.id) ?? [];
        const positions = new Set(list.map(item => item.sort));
        const trustworthy = list.length === countOf(col.id) && positions.size === list.length
          && list.every(item => typeof item.sort === 'number');
        if (!trustworthy) continue;
        list.sort((a, b) => b.sort! - a.sort!);
        raindrops.set(col.id, list.map(item => toRaindrop(item, col.id)));
      }
    }

    // ---------- Everything else, one collection at a time (in parallel) ----------
    // Every remaining collection is read, even when its count says 0: a stale
    // count must never make a bookmark look deleted.
    const separate = needed.filter(col => !raindrops.has(col.id));
    const lists = await Promise.all(separate.map(col => this.fetchCollection(col.id, countOf(col.id))));
    separate.forEach((col, index) => raindrops.set(col.id, lists[index]));
    return { collections, raindrops, marks, read: needed.map(col => col.id) };
  }

  /**
   * Reads every page of a bookmark list. The first page says how many there
   * are, so the other pages are requested together. If the list grew while
   * reading, the remaining pages are read one by one until a short page.
   */
  private async readPages(path: string, expected?: number): Promise<ApiRaindrop[]> {
    const url = (page: number) => `${path}${path.endsWith('?') ? '' : '&'}perpage=${PAGE_SIZE}&page=${page}`;
    const read = (from: number, to: number) => Promise.all(Array.from({ length: Math.max(0, to - from) }, (_, i) => this.request<ApiPage>('GET', url(from + i))));
    // With the count from the collection list, every page is asked for at
    // once. Otherwise the first page tells how many follow.
    const all = await read(0, Math.max(1, Math.ceil((expected ?? 0) / PAGE_SIZE)));
    const first = all[0];
    all.push(...await read(all.length, Math.ceil((first.count ?? 0) / PAGE_SIZE)));
    let last = all[all.length - 1];
    // The total comes with the same answer as the first page, so a full last
    // page only means "maybe more" when fewer than that total have arrived.
    const arrived = () => all.reduce((sum, data) => sum + data.items.length, 0);
    for (let page = all.length; last.items.length === PAGE_SIZE && (first.count === undefined || arrived() < first.count); page++) {
      last = await this.request<ApiPage>('GET', url(page));
      all.push(last);
    }
    // A bookmark moved between pages while reading may show up twice.
    const seen = new Set<number>();
    return all.flatMap(data => data.items).filter(item => !seen.has(item._id) && Boolean(seen.add(item._id)));
  }

  private async fetchCollection(collectionId: number, expected?: number): Promise<RemoteRaindrop[]> {
    return (await this.readPages(`/raindrops/${collectionId}?sort=-sort`, expected)).map(item => toRaindrop(item, collectionId));
  }

  async fetchOrder(collectionId: number): Promise<number[]> {
    return (await this.fetchCollection(collectionId)).map(drop => drop.id);
  }

  // ---------- Collections ----------

  async createCollection({ title, parentId }: { title: string; parentId: number | null }): Promise<RemoteCollection> {
    const data = await this.request<{ item: ApiCollection }>('POST', '/collection',
      { title, ...(parentId !== null ? { parent: { $id: parentId } } : {}) });
    return { id: data.item._id, title: data.item.title, parentId, readOnly: false };
  }

  async updateCollection(id: number, changes: { title?: string; parentId?: number | null }): Promise<RemoteCollection> {
    const body: Record<string, unknown> = {};
    if (changes.title !== undefined) body.title = changes.title;
    if (changes.parentId !== undefined) body.parent = changes.parentId === null ? { $id: null } : { $id: changes.parentId };
    const data = await this.request<{ item: ApiCollection }>('PUT', `/collection/${id}`, body);
    return { id, title: data.item.title, parentId: data.item.parent?.$id ?? null, readOnly: false };
  }

  async deleteCollection(id: number): Promise<void> {
    await this.request('DELETE', `/collection/${id}`);
  }

  async reorderCollections(_parentId: number, orderedIds: number[]): Promise<void> {
    // Setting `sort` to N moves a collection to position N among its siblings
    // (Raindrop renumbers them 0, 1, 2… after each change). Placing each item at
    // its index in turn gives the target order. Folder reorders are rare.
    for (let index = 0; index < orderedIds.length; index++) {
      await this.request('PUT', `/collection/${orderedIds[index]}`, { sort: index });
    }
  }

  // ---------- Raindrops ----------

  async createRaindrops(items: { title: string; link: string; collectionId: number }[]): Promise<RemoteRaindrop[]> {
    const data = await this.request<{ items: ApiRaindrop[] }>('POST', '/raindrops', {
      items: items.map(item => ({ title: item.title, link: item.link, collection: { $id: item.collectionId } }))
    });
    return data.items.map((item, index) => toRaindrop(item, items[index]?.collectionId ?? UNSORTED_ID));
  }

  async updateRaindrop(id: number, changes: { title?: string; link?: string; collectionId?: number; order?: number }): Promise<RemoteRaindrop> {
    const body: Record<string, unknown> = {};
    if (changes.title !== undefined) body.title = changes.title;
    if (changes.link !== undefined) body.link = changes.link;
    if (changes.collectionId !== undefined) body.collection = { $id: changes.collectionId };
    if (changes.order !== undefined) body.order = changes.order;
    const data = await this.request<{ item: ApiRaindrop }>('PUT', `/raindrop/${id}`, body);
    return toRaindrop(data.item, changes.collectionId ?? UNSORTED_ID);
  }

  async deleteRaindrop(id: number): Promise<void> {
    await this.request('DELETE', `/raindrop/${id}`);
  }

  // Many at once. "0" in the path means "wherever they are" (checked live
  // 2026-12-05: a collection id there skips bookmarks from other collections).
  async deleteRaindrops(ids: number[]): Promise<void> {
    for (let start = 0; start < ids.length; start += BATCH_SIZE) {
      await this.request('DELETE', '/raindrops/0', { ids: ids.slice(start, start + BATCH_SIZE) });
    }
  }

  async moveRaindrops(ids: number[], collectionId: number): Promise<void> {
    for (let start = 0; start < ids.length; start += BATCH_SIZE) {
      await this.request('PUT', '/raindrops/0', { ids: ids.slice(start, start + BATCH_SIZE), collection: { $id: collectionId } });
    }
  }
}

function toRaindrop(item: ApiRaindrop, fallbackCollection: number): RemoteRaindrop {
  return { id: item._id, title: item.title ?? '', link: item.link, collectionId: item.collection?.$id ?? item.collectionId ?? fallbackCollection };
}

// Siblings are ordered by `sort`, smallest first. The docs say "descending", but
// a live test account (2026-12-04) shows ascending: new subcollections get a large
// value and appear last, and after a move the values are renumbered from 0.
function compareChildren(a: ApiCollection, b: ApiCollection) { return (a.sort ?? 0) - (b.sort ?? 0); }
