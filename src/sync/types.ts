// ============================================
// RAINDROP SYNC: SHARED TYPES
// Raindrop is the main copy. Linked top-level folders in the browser mirror
// its collections. These types describe both sides and the saved link
// between them.
// ============================================

/** A Raindrop collection as the sync engine sees it. Unsorted is id -1. */
export interface RemoteCollection {
  id: number;
  title: string;
  /** null = a root collection. */
  parentId: number | null;
  /** True when this account may only read the collection (shared, viewer). */
  readOnly: boolean;
}

/** A Raindrop bookmark ("raindrop"). */
export interface RemoteRaindrop {
  id: number;
  title: string;
  link: string;
  collectionId: number;
}

/** A complete download of the account. Never partial: the API layer throws instead. */
export interface RemoteData {
  /** Siblings appear in their Raindrop order. Unsorted (-1) is included. */
  collections: RemoteCollection[];
  /** Raindrops of each collection, in the collection's manual order. */
  raindrops: Map<number, RemoteRaindrop[]>;
  /** "Last changed" markers seen during this download, for a quick check next time. */
  marks?: RemoteMarks;
  /** Collections whose bookmarks were actually downloaded (the rest came from `cached`). */
  read?: number[];
}

/**
 * Raindrop's own "last changed" markers. A live test (2026-12-05) showed that
 * every bookmark change (add, edit, reorder, move in or out, delete, restore)
 * updates the collection's lastAction, and every change in the account updates
 * the user's lastUpdate. So a collection whose marker is the same as last time
 * has the same bookmarks, and its download can be skipped.
 */
export interface RemoteMarks {
  /** The user's lastUpdate. Stands in for Unsorted, which has no marker of its own. */
  user: string;
  /** Collection id → "lastAction|lastUpdate|count". */
  collections: Record<string, string>;
  /** When every collection was last downloaded in full (a safety net, see FULL_READ_EVERY_MS). */
  fullAt: number;
}

/** Asks for a quick download: only collections whose markers changed are read. */
export interface FetchOptions {
  /** Markers from the last complete run. Without them, everything is read. */
  since?: RemoteMarks;
  /** Bookmarks of a collection as last seen. A collection without them is always read. */
  cached?: (collectionId: number) => RemoteRaindrop[] | undefined;
}

/** What the engine needs from Raindrop. The real one is in raindropApi.ts; tests use a fake. */
export interface RemotePort {
  fetchAll(options?: FetchOptions): Promise<RemoteData>;
  createCollection(input: { title: string; parentId: number | null }): Promise<RemoteCollection>;
  updateCollection(id: number, changes: { title?: string; parentId?: number | null }): Promise<RemoteCollection>;
  deleteCollection(id: number): Promise<void>;
  /** Puts child collections of one parent in this order. */
  reorderCollections(parentId: number, orderedIds: number[]): Promise<void>;
  createRaindrops(items: { title: string; link: string; collectionId: number }[]): Promise<RemoteRaindrop[]>;
  updateRaindrop(id: number, changes: { title?: string; link?: string; collectionId?: number; order?: number }): Promise<RemoteRaindrop>;
  /** Moves the raindrop to Raindrop's Trash. */
  deleteRaindrop(id: number): Promise<void>;
  /** Moves many raindrops to Raindrop's Trash in one request. Missing ones are skipped. */
  deleteRaindrops(ids: number[]): Promise<void>;
  /** Moves many raindrops into one collection in one request. */
  moveRaindrops(ids: number[], collectionId: number): Promise<void>;
  /** Raindrop ids of one collection in its current manual order. */
  fetchOrder(collectionId: number): Promise<number[]>;
}

/** The part of chrome.bookmarks the engine uses. Tests pass an in-memory copy. */
export interface BookmarksPort {
  getTree(): Promise<chrome.bookmarks.BookmarkTreeNode[]>;
  create(bookmark: { parentId: string; index?: number; title: string; url?: string }): Promise<chrome.bookmarks.BookmarkTreeNode>;
  update(id: string, changes: { title?: string; url?: string }): Promise<chrome.bookmarks.BookmarkTreeNode>;
  move(id: string, destination: { parentId?: string; index?: number }): Promise<chrome.bookmarks.BookmarkTreeNode>;
  remove(id: string): Promise<void>;
  removeTree(id: string): Promise<void>;
}

/**
 * A linked folder. Each side keeps its own last seen values, because both
 * Chrome and Raindrop may tidy a value (for example add a trailing slash to a
 * URL). Comparing a side only with its own last value avoids endless re-sends.
 */
export interface CollectionEntry {
  localId: string;
  remoteId: number;
  localTitle: string;
  remoteTitle: string;
  localParent: string;
  remoteParent: number | null;
  readOnly: boolean;
  /** Last agreed order of child collections (remote ids). */
  childOrder: number[];
  /** Last agreed order of links (remote ids). */
  linkOrder: number[];
}

/** A linked bookmark. */
export interface RaindropEntry {
  localId: string;
  remoteId: number;
  localTitle: string;
  localUrl: string;
  remoteTitle: string;
  remoteLink: string;
  localParent: string;
  remoteCollection: number;
}

/** Everything sync remembers between runs. Saved in chrome.storage.local. */
export interface SyncState {
  version: 1;
  /** Local ids of linked top-level folders, including ones not created in Raindrop yet. */
  roots: string[];
  collections: Record<string, CollectionEntry>;
  raindrops: Record<string, RaindropEntry>;
  /**
   * Bookmarks this extension recently sent to Raindrop Trash, by browser id.
   * If Undo brings such a bookmark back, sync moves the same Raindrop item out
   * of Trash (tags and notes kept) instead of uploading a copy.
   */
  trashed?: Record<string, { remoteId: number; at: number }>;
  /** Raindrop's markers from the last complete download (see RemoteMarks). */
  marks?: RemoteMarks;
}

export function emptySyncState(): SyncState {
  return { version: 1, roots: [], collections: {}, raindrops: {} };
}

/** How long sync remembers bookmarks it sent to Trash (Undo lasts 10 seconds). */
export const TRASH_MEMORY_MS = 10 * 60_000;

/** Raindrop's built-in collection for bookmarks without a collection. */
export const UNSORTED_ID = -1;

/**
 * Most syncs only download collections that changed. Once in this long, every
 * collection is downloaded anyway, in case Raindrop missed updating a marker
 * (for example for a collection someone else shares with this account).
 */
export const FULL_READ_EVERY_MS = 60 * 60_000;

/** Above this many bookmark deletions in one run, sync stops and asks. */
export const LARGE_DELETION_LIMIT = 50;
