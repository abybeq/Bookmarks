// ============================================
// RAINDROP SYNC: HTTP CLIENT
// Talks to https://api.raindrop.io/rest/v1. Raindrop allows 120 requests a
// minute per user; the client paces itself under that and waits when told to.
// API notes: developer.raindrop.io (collections/methods, raindrops/single,
// raindrops/multiple, collections/nested-structure).
// ============================================
import type { RemoteCollection, RemoteData, RemotePort, RemoteRaindrop } from './types';
import { UNSORTED_ID } from './types';
import { RemoteNotFoundError } from './engine';

export const RAINDROP_API = 'https://api.raindrop.io/rest/v1';
const PAGE_SIZE = 50; // Raindrop's maximum
const REQUESTS_PER_MINUTE = 110; // a little under the 120 limit

/** The token was refused and could not be renewed. The user must sign in again. */
export class RaindropAuthError extends Error {}

interface ApiCollection {
  _id: number; title: string; parent?: { $id: number } | null; sort?: number;
  access?: { level?: number };
}
interface ApiRaindrop {
  _id: number; title: string; link: string; collection?: { $id: number }; collectionId?: number;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export interface TokenSource {
  /** Current access token. */
  get(): Promise<string | null>;
  /** Called after a 401. Returns a new token or null when renewal failed. */
  renew(): Promise<string | null>;
}

export class RaindropApi implements RemotePort {
  private sent: number[] = [];
  constructor(private tokens: TokenSource) {}

  /** Waits until another request fits under the per-minute limit. */
  private async pace() {
    for (;;) {
      const now = Date.now();
      this.sent = this.sent.filter(time => now - time < 60_000);
      if (this.sent.length < REQUESTS_PER_MINUTE) { this.sent.push(now); return; }
      await sleep(60_000 - (now - this.sent[0]) + 50);
    }
  }

  async request<T>(method: string, path: string, body?: unknown, attempt = 0, renewed = false): Promise<T> {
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
      if (attempt < 2) { await sleep(1000 * (attempt + 1)); return this.request(method, path, body, attempt + 1, renewed); }
      throw error;
    }
    if (response.status === 401) {
      if (renewed) throw new RaindropAuthError('Raindrop refused the token');
      token = await this.tokens.renew();
      if (!token) throw new RaindropAuthError('Raindrop refused the token');
      return this.request(method, path, body, attempt, true);
    }
    if (response.status === 429 && attempt < 5) {
      const reset = Number(response.headers.get('X-RateLimit-Reset'));
      const retryAfter = Number(response.headers.get('Retry-After'));
      const wait = retryAfter > 0 ? retryAfter * 1000 : reset > 0 ? Math.max(1000, reset * 1000 - Date.now()) : 5000 * (attempt + 1);
      await sleep(Math.min(wait, 60_000));
      return this.request(method, path, body, attempt + 1, renewed);
    }
    if (response.status >= 500 && attempt < 3) {
      await sleep(1000 * 2 ** attempt);
      return this.request(method, path, body, attempt + 1, renewed);
    }
    if (response.status === 404) throw new RemoteNotFoundError(`${method} ${path}: not found`);
    const data = await response.json().catch(() => null) as ({ result?: boolean; errorMessage?: string } & T) | null;
    if (!response.ok || !data || data.result === false) {
      throw new Error(`Raindrop ${method} ${path} failed: ${response.status} ${data?.errorMessage ?? ''}`.trim());
    }
    return data;
  }

  // ---------- Reading ----------

  async fetchAll(): Promise<RemoteData> {
    const [user, roots, children] = await Promise.all([
      this.request<{ user: { groups?: { sort?: number; collections?: number[] }[] } }>('GET', '/user'),
      this.request<{ items: ApiCollection[] }>('GET', '/collections'),
      this.request<{ items: ApiCollection[] }>('GET', '/collections/childrens')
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
    const childList = children.items.slice().sort(compareChildren);
    const collections: RemoteCollection[] = [
      { id: UNSORTED_ID, title: 'Unsorted', parentId: null, readOnly: false },
      ...rootList.map(toCollection),
      ...childList.map(toCollection)
    ];
    const raindrops = new Map<number, RemoteRaindrop[]>();
    // Every collection is read, even when its count says 0: a stale count must
    // never make a bookmark look deleted.
    for (const col of collections) raindrops.set(col.id, await this.fetchCollection(col.id));
    return { collections, raindrops };
  }

  private async fetchCollection(collectionId: number): Promise<RemoteRaindrop[]> {
    const result: RemoteRaindrop[] = [];
    for (let page = 0; ; page++) {
      const data = await this.request<{ items: ApiRaindrop[] }>('GET', `/raindrops/${collectionId}?sort=-sort&perpage=${PAGE_SIZE}&page=${page}`);
      for (const item of data.items) result.push(toRaindrop(item, collectionId));
      if (data.items.length < PAGE_SIZE) return result;
    }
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
}

function toRaindrop(item: ApiRaindrop, fallbackCollection: number): RemoteRaindrop {
  return { id: item._id, title: item.title ?? '', link: item.link, collectionId: item.collection?.$id ?? item.collectionId ?? fallbackCollection };
}

// Siblings are ordered by `sort`, smallest first. The docs say "descending", but
// a live test account (2026-12-04) shows ascending: new subcollections get a large
// value and appear last, and after a move the values are renumbered from 0.
function compareChildren(a: ApiCollection, b: ApiCollection) { return (a.sort ?? 0) - (b.sort ?? 0); }
