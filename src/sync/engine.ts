// ============================================
// RAINDROP SYNC: ENGINE
// One function, reconcile(), compares three things for every linked item:
//   1. the browser now,
//   2. Raindrop now,
//   3. how both looked after the last successful sync (the saved state).
// A side "changed" when it differs from its own saved value. When both sides
// changed the same field, Raindrop wins (decision of 4 December).
//
// Two modes:
//   full: downloads Raindrop and syncs both ways (every 5 minutes, on tab
//         open, on Sync now).
//   push: no download. Raindrop is assumed unchanged since the last sync, so
//         only browser edits go out. Used right after a browser edit.
// ============================================
import type {
  BookmarksPort, CollectionEntry, FetchOptions, RaindropEntry, RemoteCollection, RemoteData,
  RemotePort, RemoteRaindrop, SyncState
} from './types';
import { FULL_READ_EVERY_MS, LARGE_DELETION_LIMIT, TRASH_MEMORY_MS, UNSORTED_ID } from './types';
import { fillSlots, onlyIn, planMoves, sameOrder } from './order';

type Node = chrome.bookmarks.BookmarkTreeNode;

export interface ReconcileOptions {
  local: BookmarksPort;
  remote: RemotePort;
  state: SyncState;
  /** The browser folder shown as the extension's root ("Other bookmarks"). */
  rootFolderId: string;
  mode: 'full' | 'push';
  /** Set after the user confirmed a large deletion. */
  allowLargeDeletion?: boolean;
  /** Saves progress now and then, so a restart does not create duplicates. */
  checkpoint?: () => Promise<void>;
  /** Current time, for tests. */
  now?: number;
  /**
   * Full mode only: download just the Raindrop collections whose markers
   * changed since the last complete run. Ignored when there are no markers yet
   * or the last full download is older than FULL_READ_EVERY_MS.
   */
  quick?: boolean;
}

export interface ReconcileResult {
  outcome: 'done' | 'needs-confirm';
  /** How many bookmarks this run wanted to delete, per side. */
  pendingDeletion?: { inBrowser: number; inRaindrop: number };
  /** Number of writes made on both sides. */
  writes: number;
}

/** An HTTP 404 from Raindrop: the item is already gone there. */
export class RemoteNotFoundError extends Error {}

interface LocalIndex {
  nodes: Map<string, Node>;
  /** Every node inside a linked tree, mapped to its linked top-level folder. */
  linked: Map<string, string>;
}

function indexLocal(roots: Node[], state: SyncState, rootFolderId: string): LocalIndex {
  const nodes = new Map<string, Node>();
  const walk = (node: Node) => { nodes.set(node.id, node); node.children?.forEach(walk); };
  roots.forEach(walk);
  const linked = new Map<string, string>();
  for (const rootId of state.roots) {
    const root = nodes.get(rootId);
    if (!root || root.url || root.parentId !== rootFolderId) continue;
    const mark = (node: Node) => { linked.set(node.id, rootId); node.children?.forEach(mark); };
    mark(root);
  }
  return { nodes, linked };
}

/** Builds Raindrop's state from the saved state, for push mode. */
function remoteFromState(state: SyncState): RemoteData {
  const entries = Object.values(state.collections);
  const byParent = new Map<number | null, CollectionEntry[]>();
  for (const entry of entries) {
    const list = byParent.get(entry.remoteParent) ?? [];
    list.push(entry);
    byParent.set(entry.remoteParent, list);
  }
  const collections: RemoteCollection[] = [];
  for (const entry of entries) {
    // Siblings in their last agreed order: the parent's childOrder.
    collections.push({ id: entry.remoteId, title: entry.remoteTitle, parentId: entry.remoteParent, readOnly: entry.readOnly });
  }
  const orderOf = new Map<number, number>();
  for (const entry of entries) entry.childOrder.forEach((id, index) => orderOf.set(id, index));
  collections.sort((a, b) => (orderOf.get(a.id) ?? 0) - (orderOf.get(b.id) ?? 0));
  const drops = Object.values(state.raindrops);
  const raindrops = new Map<number, RemoteRaindrop[]>();
  for (const entry of entries) raindrops.set(entry.remoteId, savedDrops(entry, drops));
  return { collections, raindrops };
}

/** A collection's bookmarks as Raindrop had them at the end of the last run. */
function savedDrops(entry: CollectionEntry, drops: RaindropEntry[]): RemoteRaindrop[] {
  const position = new Map(entry.linkOrder.map((id, index) => [id, index]));
  return drops
    .filter(drop => drop.remoteCollection === entry.remoteId)
    .sort((a, b) => (position.get(a.remoteId) ?? Infinity) - (position.get(b.remoteId) ?? Infinity))
    .map(drop => ({ id: drop.remoteId, title: drop.remoteTitle, link: drop.remoteLink, collectionId: drop.remoteCollection }));
}

/** Download options for a quick full run, or none when everything must be read. */
function quickFetch(state: SyncState, now: number): FetchOptions | undefined {
  const since = state.marks;
  if (!since || now - since.fullAt >= FULL_READ_EVERY_MS) return undefined;
  const byRemote = new Map(Object.values(state.collections).map(entry => [entry.remoteId, entry]));
  const drops = Object.values(state.raindrops);
  return {
    since,
    cached: id => { const entry = byRemote.get(id); return entry ? savedDrops(entry, drops) : undefined; }
  };
}

export async function reconcile(options: ReconcileOptions): Promise<ReconcileResult> {
  const { local, remote, state, rootFolderId, mode } = options;
  let writes = 0;
  let sinceCheckpoint = 0;
  let lastCheckpoint = Date.now();
  // Progress is saved every 20 writes, but at most every 300 ms: the saved
  // state of a big account is several hundred KB, and saving it after every
  // 20 of 3000 new bookmarks took seconds on its own.
  const wrote = async (count = 1) => {
    writes += count;
    sinceCheckpoint += count;
    if (sinceCheckpoint >= 20 && options.checkpoint && Date.now() - lastCheckpoint >= 300) {
      sinceCheckpoint = 0;
      await options.checkpoint();
      lastCheckpoint = Date.now();
    }
  };

  const now = options.now ?? Date.now();
  // Old Trash memories are of no use to Undo any more.
  if (state.trashed) {
    for (const [key, item] of Object.entries(state.trashed)) if (now - item.at > TRASH_MEMORY_MS) delete state.trashed[key];
  }

  // ---------- Read both sides ----------
  const quick = mode === 'full' && options.quick ? quickFetch(state, now) : undefined;
  const remoteData = mode === 'full' ? await remote.fetchAll(quick ?? {}) : remoteFromState(state);
  const remoteCols = new Map(remoteData.collections.map(col => [col.id, col]));
  // A shared collection may name a parent this account cannot see: treat it as a root.
  for (const col of remoteData.collections) if (col.parentId !== null && !remoteCols.has(col.parentId)) col.parentId = null;
  const remoteDrops = new Map<number, RemoteRaindrop>();
  for (const list of remoteData.raindrops.values()) for (const drop of list) remoteDrops.set(drop.id, drop);
  let index = indexLocal(await local.getTree(), state, rootFolderId);
  const refreshLocal = async () => { index = indexLocal(await local.getTree(), state, rootFolderId); };

  const colByRemote = () => new Map(Object.values(state.collections).map(entry => [entry.remoteId, entry]));
  const dropByRemote = () => new Map(Object.values(state.raindrops).map(entry => [entry.remoteId, entry]));

  /**
   * Forgets a collection, its subcollections and their bookmarks (by saved
   * Raindrop structure). `trashed`: this run deleted the collection, so its
   * bookmarks are in Raindrop Trash and Undo may want them back.
   */
  const forgetSubtree = (remoteId: number, trashed = false) => {
    forgetCollectionTree(state, remoteId, trashed ? now : null);
  };
  /** Remembers a bookmark this run sent to Raindrop Trash. */
  const rememberTrashed = (localId: string, remoteId: number) => {
    (state.trashed ??= {})[localId] = { remoteId, at: now };
  };

  /** Links (not folders) inside a local folder, recursively. */
  const countLinks = (node: Node | undefined): number => !node ? 0 : node.url ? 1
    : (node.children ?? []).reduce((sum, child) => sum + countLinks(child), 0);

  /** Raindrops inside a Raindrop collection and its subcollections. */
  const countRemoteDrops = (collectionId: number): number => {
    let total = remoteData.raindrops.get(collectionId)?.length ?? 0;
    for (const col of remoteData.collections) if (col.parentId === collectionId) total += countRemoteDrops(col.id);
    return total;
  };

  // ---------- Safety check before any write ----------
  // An incomplete download never gets here (fetchAll throws). Still, a big
  // deletion is more often a mistake than an intent, so it waits for a yes.
  {
    const browserDeletes = new Set<string>();
    let raindropDeletes = 0;
    for (const entry of Object.values(state.collections)) {
      const remoteGone = !remoteCols.has(entry.remoteId);
      const localNode = index.nodes.get(entry.localId);
      if (remoteGone && localNode) {
        const collect = (node: Node) => { if (node.url) browserDeletes.add(node.id); node.children?.forEach(collect); };
        collect(localNode);
      } else if (!localNode && !remoteGone && mode === 'full') {
        raindropDeletes += countRemoteDrops(entry.remoteId);
      } else if (localNode && !remoteGone && entry.remoteParent === null && localNode.parentId !== rootFolderId && !entry.readOnly && entry.remoteId !== UNSORTED_ID) {
        // A synced top-level folder moved into a local folder (for example in
        // the browser's own bookmark manager) deletes its collection.
        raindropDeletes += countRemoteDrops(entry.remoteId);
      }
    }
    const folders = colByRemote();
    for (const entry of Object.values(state.raindrops)) {
      const remoteGone = !remoteDrops.has(entry.remoteId);
      const localNode = index.nodes.get(entry.localId);
      const folder = folders.get(entry.remoteCollection);
      if (remoteGone && localNode) browserDeletes.add(entry.localId);
      else if (!localNode && !remoteGone && mode === 'full' && folder && index.nodes.has(folder.localId)) raindropDeletes++;
    }
    const total = browserDeletes.size + raindropDeletes;
    if (total > LARGE_DELETION_LIMIT && !options.allowLargeDeletion) {
      return { outcome: 'needs-confirm', pendingDeletion: { inBrowser: browserDeletes.size, inRaindrop: raindropDeletes }, writes: 0 };
    }
  }

  // Remote collections this run deleted; their contents went to Trash with them.
  const deletedRemote = new Set<number>();
  const remoteAncestorDeleted = (collectionId: number | null): boolean => {
    const seen = new Set<number>();
    for (let id = collectionId; id !== null && !seen.has(id); id = remoteCols.get(id)?.parentId ?? null) {
      if (deletedRemote.has(id)) return true;
      seen.add(id);
    }
    return false;
  };
  const isReadOnly = (collectionId: number) => remoteCols.get(collectionId)?.readOnly ?? false;
  // Collections where this run added or moved in bookmarks. Raindrop decides
  // where those land, so their real order is read again before reordering.
  const dirtyOrder = new Set<number>();

  /** Where a local folder or link sits, in Raindrop terms. */
  const localPlace = (node: Node): number | null | 'outside' => {
    if (!index.linked.has(node.id)) {
      // A former subfolder dragged to the root becomes a new root collection.
      return node.parentId === rootFolderId && !node.url && state.collections[node.id] ? null : 'outside';
    }
    if (node.parentId === rootFolderId) return null;
    const parent = state.collections[node.parentId!];
    return parent && index.linked.has(parent.localId) ? parent.remoteId : 'outside';
  };

  const removeLocal = async (node: Node) => {
    if (node.url) await local.remove(node.id); else await local.removeTree(node.id);
    await wrote();
  };

  const tolerateGone = async (operation: () => Promise<unknown>): Promise<boolean> => {
    try { await operation(); return true; }
    catch (error) { if (error instanceof RemoteNotFoundError) return false; throw error; }
  };

  // ---------- 1. Linked folders ----------
  const savedFolders = colByRemote();
  const depthOf = (entry: CollectionEntry) => {
    let depth = 0;
    for (let id = entry.remoteParent; id !== null && depth < 100; depth++) id = savedFolders.get(id)?.remoteParent ?? null;
    return depth;
  };
  for (const entry of Object.values(state.collections).sort((a, b) => depthOf(a) - depthOf(b))) {
    if (!state.collections[entry.localId]) continue; // forgotten by a parent earlier in this loop
    const col = remoteCols.get(entry.remoteId);
    const node = index.nodes.get(entry.localId);
    if (!col && !node) { forgetSubtree(entry.remoteId); continue; }
    if (!col) {
      // Deleted in Raindrop: delete the browser folder too.
      await removeLocal(node!);
      forgetSubtree(entry.remoteId);
      continue;
    }
    if (!node || node.url) {
      // Deleted in the browser: delete the collection (Raindrop moves its bookmarks to Trash).
      const trashed = !remoteAncestorDeleted(col.parentId) && !col.readOnly && col.id !== UNSORTED_ID;
      if (trashed) {
        await tolerateGone(() => remote.deleteCollection(col.id));
        await wrote();
      }
      deletedRemote.add(col.id);
      forgetSubtree(entry.remoteId, trashed || remoteAncestorDeleted(col.parentId));
      state.roots = state.roots.filter(id => id !== entry.localId);
      continue;
    }
    entry.readOnly = col.readOnly;

    // Title
    const remoteTitleChanged = col.title !== entry.remoteTitle;
    const localTitleChanged = node.title !== entry.localTitle;
    if (remoteTitleChanged || (localTitleChanged && (col.readOnly || col.id === UNSORTED_ID))) {
      if (node.title !== col.title) { node.title = (await local.update(node.id, { title: col.title })).title; await wrote(); }
      entry.localTitle = node.title;
      entry.remoteTitle = col.title;
    } else if (localTitleChanged) {
      const updated = await remote.updateCollection(col.id, { title: node.title });
      await wrote();
      entry.remoteTitle = updated.title;
      entry.localTitle = node.title;
    }

    // Parent
    const remoteMoved = col.parentId !== entry.remoteParent;
    const localMoved = node.parentId !== entry.localParent;
    if (remoteMoved || (localMoved && (col.readOnly || col.id === UNSORTED_ID))) {
      const targetParent = col.parentId === null ? rootFolderId : colByRemote().get(col.parentId)?.localId;
      if (!targetParent || !index.nodes.has(targetParent)) {
        // Moved under a collection the browser does not mirror.
        await removeLocal(node);
        forgetSubtree(col.id);
        continue;
      }
      if (node.parentId !== targetParent) { await local.move(node.id, { parentId: targetParent }); await wrote(); }
      node.parentId = targetParent;
      entry.localParent = targetParent;
      entry.remoteParent = col.parentId;
      if (col.parentId === null && !state.roots.includes(node.id)) state.roots.push(node.id);
      await refreshLocal();
    } else if (localMoved) {
      const place = localPlace(node);
      if (place === 'outside') {
        // A folder moved out of the synced group, at any level: its collection
        // is deleted and its bookmarks go to Raindrop Trash. The browser folder
        // stays where it was put, as a local folder. Unsorted and shared
        // collections cannot be deleted; they come back on the next full sync.
        const trashed = !col.readOnly && col.id !== UNSORTED_ID;
        if (trashed) {
          await tolerateGone(() => remote.deleteCollection(col.id));
          await wrote();
          deletedRemote.add(col.id);
        }
        forgetSubtree(col.id, trashed);
        state.roots = state.roots.filter(id => id !== node.id);
        continue;
      }
      await remote.updateCollection(col.id, { parentId: place });
      await wrote();
      entry.remoteParent = place;
      entry.localParent = node.parentId!;
      if (place === null) { if (!state.roots.includes(node.id)) state.roots.push(node.id); }
      else state.roots = state.roots.filter(id => id !== node.id);
      await refreshLocal();
    }
  }

  // ---------- 2. Collections new in Raindrop ----------
  const createdLocalFolders = new Set<string>();
  if (mode === 'full') {
    // Parents before children. Siblings keep Raindrop order.
    const depth = (col: RemoteCollection): number => {
      let d = 0;
      for (let id = col.parentId; id !== null && d < 100; d++) id = remoteCols.get(id)?.parentId ?? null;
      return d;
    };
    const ordered = remoteData.collections.map((col, position) => ({ col, position, depth: depth(col) }))
      .sort((a, b) => a.depth - b.depth || a.position - b.position).map(item => item.col);
    for (const col of ordered) {
      const known = colByRemote();
      if (known.has(col.id)) continue;
      let parentLocal: string;
      if (col.parentId === null || !remoteCols.has(col.parentId)) {
        parentLocal = rootFolderId;
      } else {
        const parent = known.get(col.parentId);
        if (!parent || !index.nodes.has(parent.localId)) continue;
        parentLocal = parent.localId;
      }
      const folder = await local.create({ parentId: parentLocal, title: col.title });
      await wrote();
      createdLocalFolders.add(folder.id);
      state.collections[folder.id] = {
        localId: folder.id, remoteId: col.id, localTitle: folder.title, remoteTitle: col.title,
        localParent: parentLocal, remoteParent: parentLocal === rootFolderId ? null : col.parentId,
        readOnly: col.readOnly, childOrder: [], linkOrder: []
      };
      if (parentLocal === rootFolderId) state.roots.push(folder.id);
      index.nodes.set(folder.id, folder);
      index.linked.set(folder.id, folder.id);
    }
    await refreshLocal();
  }

  // ---------- 3. Folders new in the browser ----------
  const createdRemoteFolders = new Set<number>();
  {
    const visit = async (node: Node) => {
      if (node.url) return;
      let entry = state.collections[node.id];
      if (!entry) {
        const isRoot = node.parentId === rootFolderId;
        const parent = isRoot ? null : state.collections[node.parentId!];
        if (!isRoot && (!parent || parent.remoteId === UNSORTED_ID || parent.readOnly)) return; // cannot exist in Raindrop
        const col = await remote.createCollection({ title: node.title, parentId: parent ? parent.remoteId : null });
        await wrote();
        createdRemoteFolders.add(col.id);
        entry = state.collections[node.id] = {
          localId: node.id, remoteId: col.id, localTitle: node.title, remoteTitle: col.title,
          localParent: node.parentId!, remoteParent: parent ? parent.remoteId : null,
          readOnly: false, childOrder: [], linkOrder: []
        };
        remoteCols.set(col.id, { ...col, parentId: entry.remoteParent });
      }
      for (const child of node.children ?? []) await visit(child);
    };
    for (const rootId of state.roots) {
      const root = index.nodes.get(rootId);
      if (root && !root.url && root.parentId === rootFolderId) await visit(root);
    }
  }

  // ---------- 4. Linked bookmarks ----------
  await refreshLocal();
  // Deletions and plain moves are collected and sent together after the loop:
  // one request per 100 bookmarks instead of one each. Their saved entries
  // stay until Raindrop has answered, so a failed request is simply retried
  // by the next run.
  const toTrash: string[] = [];
  const toMove: { localId: string; collectionId: number; parentId: string }[] = [];
  for (const entry of Object.values(state.raindrops)) {
    const drop = remoteDrops.get(entry.remoteId);
    const node = index.nodes.get(entry.localId);
    if (!drop && !node) { delete state.raindrops[entry.localId]; continue; }
    if (!drop) {
      // Deleted or trashed in Raindrop.
      if (node!.url) await removeLocal(node!);
      delete state.raindrops[entry.localId];
      continue;
    }
    if (!node || !node.url) {
      // Deleted in the browser: send to Raindrop's Trash.
      if (!remoteAncestorDeleted(drop.collectionId) && !isReadOnly(drop.collectionId)) { toTrash.push(entry.localId); continue; }
      delete state.raindrops[entry.localId];
      continue;
    }
    const readOnly = isReadOnly(drop.collectionId);

    // Title and URL, each field on its own.
    const changes: { title?: string; link?: string } = {};
    const localChanges: { title?: string; url?: string } = {};
    if (drop.title !== entry.remoteTitle || (readOnly && node.title !== entry.localTitle)) {
      if (node.title !== drop.title) localChanges.title = drop.title;
      entry.remoteTitle = drop.title;
    } else if (node.title !== entry.localTitle) changes.title = node.title;
    if (drop.link !== entry.remoteLink || (readOnly && node.url !== entry.localUrl)) {
      if (node.url !== drop.link) localChanges.url = drop.link;
      entry.remoteLink = drop.link;
    } else if (node.url !== entry.localUrl) changes.link = node.url;
    if (localChanges.title !== undefined || localChanges.url !== undefined) {
      const updated = await local.update(node.id, localChanges);
      await wrote();
      node.title = updated.title; node.url = updated.url;
    }
    entry.localTitle = node.title;
    entry.localUrl = node.url!;

    // Collection
    const remoteMoved = drop.collectionId !== entry.remoteCollection;
    const localMoved = node.parentId !== entry.localParent;
    let collectionChange: number | undefined;
    if (remoteMoved || (localMoved && readOnly)) {
      const target = colByRemote().get(drop.collectionId);
      if (!target || !index.nodes.has(target.localId)) {
        await removeLocal(node);
        delete state.raindrops[entry.localId];
        continue;
      }
      if (node.parentId !== target.localId) { await local.move(node.id, { parentId: target.localId }); await wrote(); }
      entry.localParent = target.localId;
      entry.remoteCollection = drop.collectionId;
    } else if (localMoved) {
      const place = localPlace(node);
      if (place === 'outside' || place === null) {
        // Moved out of Raindrop folders: Raindrop moves it to Trash.
        toTrash.push(entry.localId);
        continue;
      }
      if (isReadOnly(place)) {
        // Cannot write there: forget the link, leave it as a plain browser bookmark copy.
        delete state.raindrops[entry.localId];
        continue;
      }
      collectionChange = place;
    }

    if (collectionChange !== undefined && changes.title === undefined && changes.link === undefined) {
      toMove.push({ localId: entry.localId, collectionId: collectionChange, parentId: node.parentId! });
      continue;
    }
    if (changes.title !== undefined || changes.link !== undefined || collectionChange !== undefined) {
      const ok = await tolerateGone(async () => {
        const updated = await remote.updateRaindrop(drop.id, { ...changes, ...(collectionChange !== undefined ? { collectionId: collectionChange } : {}) });
        entry.remoteTitle = updated.title;
        entry.remoteLink = updated.link;
        if (collectionChange !== undefined) {
          dirtyOrder.add(collectionChange);
          entry.remoteCollection = collectionChange;
          entry.localParent = node.parentId!;
          drop.collectionId = collectionChange;
        }
      });
      await wrote();
      if (!ok) delete state.raindrops[entry.localId];
    }
  }

  if (toTrash.length) {
    await remote.deleteRaindrops(toTrash.map(id => state.raindrops[id].remoteId));
    await wrote(toTrash.length);
    for (const id of toTrash) { rememberTrashed(id, state.raindrops[id].remoteId); delete state.raindrops[id]; }
  }
  const moveTargets = new Map<number, typeof toMove>();
  for (const move of toMove) moveTargets.set(move.collectionId, [...(moveTargets.get(move.collectionId) ?? []), move]);
  for (const [collectionId, moves] of moveTargets) {
    await remote.moveRaindrops(moves.map(move => state.raindrops[move.localId].remoteId), collectionId);
    await wrote(moves.length);
    dirtyOrder.add(collectionId);
    for (const move of moves) {
      const entry = state.raindrops[move.localId];
      entry.remoteCollection = collectionId;
      entry.localParent = move.parentId;
      const drop = remoteDrops.get(entry.remoteId);
      if (drop) drop.collectionId = collectionId;
    }
  }

  // ---------- 5. Bookmarks new in Raindrop ----------
  const createdLocalLinks = new Set<string>();
  if (mode === 'full') {
    const known = dropByRemote();
    for (const [collectionId, drops] of remoteData.raindrops) {
      const folder = colByRemote().get(collectionId);
      if (!folder || !index.nodes.has(folder.localId)) continue;
      for (const drop of drops) {
        if (known.has(drop.id)) continue;
        const node = await local.create({ parentId: folder.localId, title: drop.title, url: drop.link });
        await wrote();
        createdLocalLinks.add(node.id);
        state.raindrops[node.id] = {
          localId: node.id, remoteId: drop.id, localTitle: node.title, localUrl: node.url!,
          remoteTitle: drop.title, remoteLink: drop.link, localParent: folder.localId, remoteCollection: collectionId
        };
      }
    }
  }

  // ---------- 6. Bookmarks new in the browser ----------
  await refreshLocal();
  const createdRemoteDrops = new Set<number>();
  for (const folder of Object.values(state.collections)) {
    const node = index.nodes.get(folder.localId);
    if (!node || !index.linked.has(node.id) || folder.readOnly) continue;
    const fresh: Node[] = [];
    for (const child of node.children ?? []) {
      if (!child.url || state.raindrops[child.id]) continue;
      // Brought back by Undo: move the same Raindrop item out of Trash, so its
      // tags and notes come back too. If Trash no longer has it, upload anew.
      const memory = state.trashed?.[child.id];
      if (memory) {
        delete state.trashed![child.id];
        const restored = await tolerateGone(async () => {
          const drop = await remote.updateRaindrop(memory.remoteId, { collectionId: folder.remoteId, title: child.title, link: child.url! });
          state.raindrops[child.id] = {
            localId: child.id, remoteId: drop.id, localTitle: child.title, localUrl: child.url!,
            remoteTitle: drop.title, remoteLink: drop.link, localParent: node.id, remoteCollection: folder.remoteId
          };
          const list = remoteData.raindrops.get(folder.remoteId) ?? [];
          list.push({ ...drop, collectionId: folder.remoteId });
          remoteData.raindrops.set(folder.remoteId, list);
        });
        await wrote();
        if (restored) { dirtyOrder.add(folder.remoteId); continue; }
      }
      fresh.push(child);
    }
    for (let start = 0; start < fresh.length; start += 100) {
      const batch = fresh.slice(start, start + 100);
      const created = await remote.createRaindrops(batch.map(child => ({ title: child.title, link: child.url!, collectionId: folder.remoteId })));
      await wrote(batch.length);
      dirtyOrder.add(folder.remoteId);
      const unused = created.slice();
      batch.forEach((child, position) => {
        // Raindrop answers in the same order; if counts differ, match by URL instead.
        const drop = created.length === batch.length ? created[position]
          : unused.splice(unused.findIndex(item => item.link === child.url), 1)[0];
        if (!drop) return;
        createdRemoteDrops.add(drop.id);
        state.raindrops[child.id] = {
          localId: child.id, remoteId: drop.id, localTitle: child.title, localUrl: child.url!,
          remoteTitle: drop.title, remoteLink: drop.link, localParent: node.id, remoteCollection: folder.remoteId
        };
        const list = remoteData.raindrops.get(folder.remoteId) ?? [];
        list.push({ ...drop, collectionId: folder.remoteId });
        remoteData.raindrops.set(folder.remoteId, list);
      });
    }
  }

  // ---------- 7. Order ----------
  // Links and subfolders are two separate lists in Raindrop. The browser keeps
  // its own mix of the two; only each list's order is synced.
  await refreshLocal();
  const dropsNow = dropByRemote();
  const foldersNow = colByRemote();
  const raindropsByLocal = (id: string) => state.raindrops[id]?.remoteId;
  const collectionsByLocal = (id: string) => state.collections[id]?.remoteId;
  for (const folder of Object.values(state.collections)) {
    const node = index.nodes.get(folder.localId);
    if (!node || !index.linked.has(node.id)) continue;
    const children = (node.children ?? []).map(child => child.id);

    for (const kind of ['links', 'folders'] as const) {
      const toRemote = kind === 'links' ? raindropsByLocal : collectionsByLocal;
      const isKind = (id: string) => {
        const child = index.nodes.get(id);
        return Boolean(child && (kind === 'links' ? child.url : !child.url) && toRemote(id) !== undefined);
      };
      const localOrder = children.filter(isKind).map(id => toRemote(id)!);
      const dirty = kind === 'links' && dirtyOrder.has(folder.remoteId);
      let remoteOrder = kind === 'links'
        ? (remoteData.raindrops.get(folder.remoteId) ?? []).map(drop => drop.id).filter(id => dropsNow.get(id)?.localParent === node.id)
        : remoteData.collections.filter(col => col.parentId === folder.remoteId).map(col => col.id)
          .concat([...createdRemoteFolders].filter(id => remoteCols.get(id)?.parentId === folder.remoteId))
          .filter((id, position, list) => list.indexOf(id) === position && foldersNow.get(id)?.localParent === node.id);
      if (dirty) remoteOrder = (await remote.fetchOrder(folder.remoteId)).filter(id => dropsNow.get(id)?.localParent === node.id);
      const saved = kind === 'links' ? folder.linkOrder : folder.childOrder;
      const common = new Set(localOrder.filter(id => remoteOrder.includes(id) && saved.includes(id)));
      const remoteChanged = !sameOrder(onlyIn(remoteOrder, common), onlyIn(saved, common));
      const localChanged = !sameOrder(onlyIn(localOrder, common), onlyIn(saved, common));
      const newFromRemote = children.some(id => (kind === 'links' ? createdLocalLinks : createdLocalFolders).has(id));
      const newFolders = kind === 'folders' && localOrder.some(id => createdRemoteFolders.has(id));
      let finalOrder = localOrder;

      if (!dirty && (remoteChanged || newFromRemote || folder.readOnly) && mode === 'full' && !sameOrder(remoteOrder, localOrder)) {
        // Raindrop decides: rearrange the browser folder.
        const localById = new Map<number, string>();
        for (const id of children) if (isKind(id)) localById.set(toRemote(id)!, id);
        const wanted = remoteOrder.map(id => localById.get(id)).filter((id): id is string => Boolean(id));
        const target = fillSlots(children, isKind, wanted);
        const current = children.slice();
        for (let i = 0; i < target.length; i++) {
          if (current[i] === target[i]) continue;
          await local.move(target[i], { parentId: node.id, index: i });
          await wrote();
          current.splice(current.indexOf(target[i]), 1);
          current.splice(i, 0, target[i]);
        }
        children.splice(0, children.length, ...target);
        finalOrder = target.filter(isKind).map(id => toRemote(id)!);
      } else if ((localChanged || dirty || newFolders) && !folder.readOnly && !sameOrder(remoteOrder, localOrder)) {
        // The browser decides: move the fewest items in Raindrop.
        if (kind === 'links') {
          for (const move of planMoves(remoteOrder, localOrder)) {
            await tolerateGone(() => remote.updateRaindrop(move.id, { order: move.index }));
            await wrote();
          }
        } else if (folder.remoteId !== UNSORTED_ID) {
          await remote.reorderCollections(folder.remoteId, localOrder);
          await wrote();
        }
      }
      if (kind === 'links') folder.linkOrder = finalOrder; else folder.childOrder = finalOrder;
    }
  }

  // ---------- Tidy up ----------
  state.roots = state.roots.filter((id, position, list) => list.indexOf(id) === position && index.nodes.has(id));
  // Saved only now, when every Raindrop change seen in this download is applied.
  // Markers are from before this run's own writes, so the next quick run reads
  // the collections this run changed once more. That costs a little, but it can
  // never skip a change.
  if (mode === 'full' && remoteData.marks) state.marks = { ...remoteData.marks, fullAt: quick ? quick.since!.fullAt : now };
  return { outcome: 'done', writes };
}

/**
 * Forgets a collection, its subcollections and their bookmarks. With
 * `trashedAt`, the bookmarks are remembered as sent to Raindrop Trash.
 */
function forgetCollectionTree(state: SyncState, remoteId: number, trashedAt: number | null) {
  const doomed = new Set<number>([remoteId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const other of Object.values(state.collections)) {
      if (other.remoteParent !== null && doomed.has(other.remoteParent) && !doomed.has(other.remoteId)) { doomed.add(other.remoteId); grew = true; }
    }
  }
  for (const [key, other] of Object.entries(state.collections)) if (doomed.has(other.remoteId)) delete state.collections[key];
  for (const [key, drop] of Object.entries(state.raindrops)) {
    if (!doomed.has(drop.remoteCollection)) continue;
    if (trashedAt !== null) (state.trashed ??= {})[key] = { remoteId: drop.remoteId, at: trashedAt };
    delete state.raindrops[key];
  }
}

/**
 * Removes the link of one top-level folder. The caller deletes the
 * collection; pass `trashedAt` so Undo can bring its bookmarks back.
 */
export function unlinkFolder(state: SyncState, localId: string, trashedAt: number | null = null): number | null {
  const entry = state.collections[localId];
  state.roots = state.roots.filter(id => id !== localId);
  if (!entry) return null;
  forgetCollectionTree(state, entry.remoteId, trashedAt);
  return entry.remoteId;
}

/**
 * Undo recreated deleted bookmarks and folders, which gives them new browser
 * ids. This moves everything sync knew about the old ids to the new ones, so
 * the next sync sees the same items back in place instead of new ones.
 */
export function renameLocalIds(state: SyncState, pairs: [string, string][]) {
  const map = new Map(pairs.filter(([from, to]) => from !== to));
  if (!map.size) return;
  const swap = (id: string) => map.get(id) ?? id;
  const rekey = <T extends { localId: string; localParent: string }>(record: Record<string, T>) => {
    for (const [key, entry] of Object.entries(record)) {
      entry.localId = swap(entry.localId);
      entry.localParent = swap(entry.localParent);
      if (map.has(key)) { delete record[key]; record[swap(key)] = entry; }
    }
  };
  rekey(state.collections);
  rekey(state.raindrops);
  if (state.trashed) {
    for (const [key, item] of Object.entries(state.trashed)) if (map.has(key)) { delete state.trashed[key]; state.trashed[swap(key)] = item; }
  }
  state.roots = state.roots.map(swap);
}

/**
 * Called when the user answered "Keep" to a large deletion. Items Raindrop
 * deleted lose their link, so the next sync uploads them again; items the
 * browser deleted lose their link, so the next sync brings them back.
 */
export function keepInsteadOfDeleting(state: SyncState, remoteData: RemoteData, localIds: Set<string>) {
  const remoteCols = new Set(remoteData.collections.map(col => col.id));
  const remoteDrops = new Set<number>();
  for (const list of remoteData.raindrops.values()) for (const drop of list) remoteDrops.add(drop.id);
  for (const [key, entry] of Object.entries(state.collections)) {
    if (!remoteCols.has(entry.remoteId) || !localIds.has(entry.localId)) delete state.collections[key];
  }
  for (const [key, entry] of Object.entries(state.raindrops)) {
    if (!remoteDrops.has(entry.remoteId) || !localIds.has(entry.localId)) delete state.raindrops[key];
  }
}
