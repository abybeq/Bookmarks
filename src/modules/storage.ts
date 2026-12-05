import type { Bookmark, BookmarkSnapshot, DeletedBookmark, OriginalLocation, UndoAction, UndoResult } from '../types/data';
import { validateTheme, validateFolderIcons, withSettingsLock } from '../services/settings';
// ============================================
// STORAGE MODULE - Chrome Native Bookmarks
// ============================================

import {
  currentTheme, setCurrentTheme, DEFAULT_THEME, ROOT_FOLDER_ID, pushToUndoStack,
  popFromUndoStack, peekUndoStack, isUndoExpired, cleanExpiredUndoActions, requeueUndoAction
} from './state';
import {
  showNotification, isKnownFolderIcon, DEFAULT_FOLDER_ICON
} from './utils';

export { initFaviconCache, getCachedFavicon, cacheFavicon, fetchAndCacheFavicon, getFaviconHtml, getFaviconUrl } from '../services/favicons';

const FOLDER_ICONS_STORAGE_KEY = 'folderIcons';
let folderIcons: Record<string, string> = {};

// Settings retain their v2 keys and merge writes under a lock shared by all pages.
export async function loadFolderIcons() {
  try { folderIcons = validateFolderIcons((await chrome.storage.local.get(FOLDER_ICONS_STORAGE_KEY))[FOLDER_ICONS_STORAGE_KEY]); }
  catch (error) { console.error('Error loading folder icons:', error); folderIcons = {}; }
}
// Raindrop's Unsorted folder always shows the inbox icon (set from raindrop.ts).
let fixedIcon: { folderId: string; icon: string } | null = null;
export function setFixedFolderIcon(folderId: string | undefined, icon: string) { fixedIcon = folderId ? { folderId, icon } : null; }
export function getFolderIconName(folderId: string) {
  if (fixedIcon && fixedIcon.folderId === String(folderId)) return fixedIcon.icon;
  return folderIcons[String(folderId)] || DEFAULT_FOLDER_ICON;
}
export async function setFolderIconName(folderId: string, iconName: string): Promise<boolean> {
  if (!/^\d+$/.test(folderId) || !isKnownFolderIcon(iconName)) return false;
  try {
    await withSettingsLock(async () => {
      const icons = validateFolderIcons((await chrome.storage.local.get(FOLDER_ICONS_STORAGE_KEY))[FOLDER_ICONS_STORAGE_KEY]);
      if (iconName === DEFAULT_FOLDER_ICON) delete icons[folderId]; else icons[folderId] = iconName;
      await chrome.storage.local.set({ [FOLDER_ICONS_STORAGE_KEY]: icons });
      folderIcons = icons;
    });
    return true;
  } catch (error) { console.error('Error saving folder icon:', error); return false; }
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.theme) applyTheme(validateTheme(changes.theme.newValue));
  if (changes.folderIcons) {
    folderIcons = validateFolderIcons(changes.folderIcons.newValue);
    // The rendering controller can update only affected visible rows.
    if (typeof document !== 'undefined') document.dispatchEvent(new CustomEvent('folder-icons-changed'));
  }
});

let bookmarkSnapshot: Promise<BookmarkSnapshot> | null = null;
let readyBookmarkSnapshot: BookmarkSnapshot | null = null;
export function invalidateBookmarkSnapshot() { bookmarkSnapshot = null; readyBookmarkSnapshot = null; }
for (const event of [chrome.bookmarks.onCreated, chrome.bookmarks.onRemoved, chrome.bookmarks.onChanged,
  chrome.bookmarks.onMoved, chrome.bookmarks.onChildrenReordered, chrome.bookmarks.onImportEnded]) {
  event.addListener(invalidateBookmarkSnapshot);
}
async function getBookmarkSnapshot(): Promise<BookmarkSnapshot> {
  if (!bookmarkSnapshot) {
    const pending = chrome.bookmarks.getTree().then(roots => {
      const nodes = new Map<string, Bookmark>();
      const counts = new Map<string, { links: number; folders: number }>();
      function visit(node: Bookmark): { links: number; folders: number } {
        nodes.set(node.id, node);
        let links = 0, folders = 0;
        for (const child of node.children || []) {
          const childCounts = visit(child);
          links += child.url ? 1 : childCounts.links;
          folders += child.url ? 0 : 1 + childCounts.folders;
        }
        const result = { links, folders }; counts.set(node.id, result); return result;
      }
      roots.forEach(visit);
      const searchEntries: BookmarkSnapshot['searchEntries'] = [];
      function indexChildren(node: Bookmark | undefined) {
        for (const child of node?.children || []) {
          const { children: _children, ...item } = child;
          searchEntries.push({ item, parentTitle: node!.id === ROOT_FOLDER_ID ? 'Bookmarks' : node!.title,
            title: item.title.toLowerCase(), url: item.url?.toLowerCase() || '', ...counts.get(item.id)! });
          if (!child.url) indexChildren(child);
        }
      }
      indexChildren(nodes.get(ROOT_FOLDER_ID));
      searchEntries.sort((a,b) => (a.item.index ?? 0) - (b.item.index ?? 0));
      return { nodes, counts, searchEntries };
    });
    bookmarkSnapshot = pending;
    pending.catch(() => { if (bookmarkSnapshot === pending) bookmarkSnapshot = null; });
  }
  const pending = bookmarkSnapshot;
  let snapshot: BookmarkSnapshot;
  try { snapshot = await pending; }
  catch (error) { console.error('Error getting bookmark tree:', error); return { nodes: new Map(), counts: new Map(), searchEntries: [] }; }
  if (pending !== bookmarkSnapshot) return getBookmarkSnapshot();
  readyBookmarkSnapshot = snapshot;
  return snapshot;
}
function withoutChildren(node: Bookmark): Bookmark { const { children: _children, ...item } = node; return item; }
// Export must distinguish an unreadable folder from an empty one.
export async function getBookmarksStrict(folderId = ROOT_FOLDER_ID): Promise<Bookmark[]> {
  const node = readyBookmarkSnapshot?.nodes.get(folderId);
  return node ? (node.children || []).map(withoutChildren) : await chrome.bookmarks.getChildren(folderId);
}
export async function getBookmarks(folderId = ROOT_FOLDER_ID): Promise<Bookmark[]> {
  try { return await getBookmarksStrict(folderId); }
  catch (error) { console.error('Error getting bookmarks:', error); return []; }
}
export async function getBookmarkById(id: string): Promise<Bookmark | null> {
  try { const node = readyBookmarkSnapshot?.nodes.get(id); return node ? withoutChildren(node) : (await chrome.bookmarks.get(id))[0] || null; }
  catch (error) { console.error('Error getting bookmark:', error); return null; }
}
const normalizeBookmarkUrl = (url: string) => url && !/^(https?|chrome):\/\//.test(url) ? 'https://' + url : url;
export async function createBookmark(parentId: string | null, title: string, url: string): Promise<Bookmark | null> {
  try { const node = await chrome.bookmarks.create({ parentId: parentId || ROOT_FOLDER_ID, title, url: normalizeBookmarkUrl(url) }); invalidateBookmarkSnapshot(); return node; }
  catch (error) { console.error('Error creating bookmark:', error); return null; }
}
export async function createFolder(parentId: string | null, title: string): Promise<Bookmark | null> {
  try { const node = await chrome.bookmarks.create({ parentId: parentId || ROOT_FOLDER_ID, title }); invalidateBookmarkSnapshot(); return node; }
  catch (error) { console.error('Error creating folder:', error); return null; }
}
export async function updateBookmark(id: string, title: string, url: string | null = null): Promise<Bookmark | null> {
  try {
    const changes: chrome.bookmarks.UpdateChanges = { title };
    if (url !== null) changes.url = normalizeBookmarkUrl(url);
    const node = await chrome.bookmarks.update(id, changes);
    invalidateBookmarkSnapshot();
    const previous = pendingEdits.get(id); pendingEdits.delete(id);
    if (previous && (previous.title !== node.title || previous.url !== (node.url || null))) pushToUndoStack({type: 'edit', items: [previous]});
    return node;
  } catch (error) { pendingEdits.delete(id); console.error('Error updating bookmark:', error); return null; }
}
export async function deleteBookmark(id: string): Promise<boolean> {
  try {
    const node = await getBookmarkById(id); if (!node) { pendingDeletes.delete(id); return false; }
    if (node.url) await chrome.bookmarks.remove(id); else await chrome.bookmarks.removeTree(id);
    invalidateBookmarkSnapshot();
    const pending = pendingDeletes.get(id); pendingDeletes.delete(id);
    if (pending) commitPendingItem(pending);
    return true;
  } catch (error) { pendingDeletes.delete(id); console.error('Error deleting bookmark:', error); return false; }
}
export async function moveBookmark(id: string, destination: chrome.bookmarks.MoveDestination): Promise<Bookmark | null> {
  try {
    const pending = pendingMoves.get(id);
    // Sequential moves shift siblings. Capture the actual pre-write position, not a stale batch index.
    if (pending) {
      const previous = (await chrome.bookmarks.get(id))[0];
      if (!previous) throw new Error('Bookmark no longer exists');
      // Keep the rest of the saved item, such as which Raindrop group it was in.
      pending.item = {...pending.item,originalParentId:previous.parentId,originalIndex:previous.index};
    }
    const node = await chrome.bookmarks.move(id, destination);
    invalidateBookmarkSnapshot();
    pendingMoves.delete(id);
    if (pending && (node.parentId !== pending.item.originalParentId || node.index !== pending.item.originalIndex)) commitPendingItem(pending);
    return node;
  } catch (error) { pendingMoves.delete(id); console.error('Error moving bookmark:', error); return null; }
}

export function getCachedBookmarkSearchEntries() { return readyBookmarkSnapshot?.searchEntries || null; }
export async function loadBookmarkSearchEntries() { return (await getBookmarkSnapshot()).searchEntries; }
export async function getAllBookmarks(folderId = ROOT_FOLDER_ID): Promise<Bookmark[]> {
  const { nodes } = await getBookmarkSnapshot(); const result: Bookmark[] = [];
  function visit(node: Bookmark) { for (const child of node.children || []) { result.push(withoutChildren(child)); if (!child.url) visit(child); } }
  const root = nodes.get(folderId); if (root) visit(root); return result;
}
export async function getTotalBookmarkCount(folderId = ROOT_FOLDER_ID) { return getLinkCountInFolder(folderId); }
export async function getLinkCountInFolder(folderId: string) { return (await getBookmarkSnapshot()).counts.get(folderId)?.links || 0; }
export async function getFolderDescendantCount(folderId: string) { return (await getBookmarkSnapshot()).counts.get(folderId)?.folders || 0; }
export async function isFolderOrDescendant(folderId: string, targetFolderId: string) {
  if (folderId === targetFolderId) return true;
  const { nodes } = await getBookmarkSnapshot();
  if (!nodes.has(folderId) || !nodes.has(targetFolderId)) throw new Error('Cannot validate bookmark ancestry');
  let node = nodes.get(targetFolderId); const seen = new Set<string>();
  while (node) { if (node.id === folderId) return true; if (seen.has(node.id)) throw new Error('Invalid bookmark ancestry'); seen.add(node.id); node = node.parentId ? nodes.get(node.parentId) : undefined; }
  return false;
}

// ---------- Raindrop groups and Undo ----------
// Undo must put a top-level folder back into the group it came from (synced or
// not), and tell Raindrop sync which items came back. Storage does not load the
// Raindrop module; that module plugs in here at startup.
export interface UndoSyncChange { pairs: [string, string][]; link: string[]; unlink: string[] }
const undoSync = {
  isLinkedRoot: (_id: string) => false,
  afterUndo: (_change: UndoSyncChange) => {}
};
export function setUndoSyncHooks(hooks: typeof undoSync) { Object.assign(undoSync, hooks); }

/**
 * A drag can move a folder into the other group without changing its place in
 * the browser. Such folders still belong in the move's Undo. They go first in
 * the list, so Undo handles them last, after the other rows are back in place.
 */
export function commitGroupChangeForUndo(ids: string[]) {
  for (const id of ids) {
    const pending = pendingMoves.get(id);
    if (!pending || pending.committed) continue;
    pendingMoves.delete(id);
    if (pending.action.items.length === 0) { pending.action.timestamp = Date.now(); pushToUndoStack(pending.action); }
    pending.action.items.unshift(pending.item);
    pending.committed = true;
  }
}

// A prepared undo is invisible until a browser write succeeds. A batch contains only completed writes.
type PendingDelete = { action: Extract<UndoAction, {type: 'delete'}>; item: DeletedBookmark; committed: boolean };
type PendingMove = { action: Extract<UndoAction, {type: 'move'}>; item: OriginalLocation; committed: boolean };
const pendingDeletes = new Map<string, PendingDelete>();
const pendingMoves = new Map<string, PendingMove>();
const pendingEdits = new Map<string, {id: string; title: string; url: string | null}>();
function commitPendingItem(pending: PendingDelete | PendingMove) {
  // Share the action object's array so later successful members join the same undo batch.
  if (pending.action.items.length === 0) {
    pending.action.timestamp = Date.now();
    pushToUndoStack(pending.action);
  }
  if (pending.committed) return;
  if (pending.action.type === 'delete') {
    const item = pending.item as DeletedBookmark;
    const contains = (tree: DeletedBookmark, id: string): boolean => tree.id === id || tree.children.some(child => contains(child, id));
    // Parent and child may both be selected in search. Cover each deleted node exactly once.
    if (!pending.action.items.some(existing => contains(existing, item.id))) {
      for (let i = pending.action.items.length - 1; i >= 0; i--) {
        if (contains(item, pending.action.items[i].id)) pending.action.items.splice(i, 1);
      }
      pending.action.items.push(item);
    }
  }
  else pending.action.items.push(pending.item as OriginalLocation);
  pending.committed = true;
}
async function collectBookmarkData(bookmark: Bookmark): Promise<DeletedBookmark> {
  const data: DeletedBookmark = { id: bookmark.id, parentId: bookmark.parentId, index: bookmark.index, title: bookmark.title, url: bookmark.url || null, children: [] };
  if (!bookmark.url) {
    if (bookmark.parentId === ROOT_FOLDER_ID && undoSync.isLinkedRoot(bookmark.id)) data.linked = true;
    data.iconName = getFolderIconName(bookmark.id);
    // Direct reads must not silently turn an API failure into a restorable empty folder.
    for (const child of await chrome.bookmarks.getChildren(bookmark.id)) data.children.push(await collectBookmarkData(child));
  }
  return data;
}
export async function saveForUndo(bookmarkIds: string[], actionType: 'delete' = 'delete') {
  pendingDeletes.clear();
  const action: Extract<UndoAction, {type: 'delete'}> = { type: actionType, items: [], timestamp: 0 };
  const items: DeletedBookmark[] = [];
  for (const id of bookmarkIds) { const bookmark = await getBookmarkById(id); if (bookmark) items.push(await collectBookmarkData(bookmark)); }
  for (const item of items) pendingDeletes.set(item.id, { action, item, committed: false });
}
export function saveCreateForUndo(createdItems: Bookmark | Bookmark[]) {
  const items = (Array.isArray(createdItems) ? createdItems : [createdItems]).filter(Boolean).map(item => ({id: item.id, title: item.title}));
  if (items.length) pushToUndoStack({ type: 'create', items });
}
export async function saveEditForUndo(itemId: string) {
  pendingEdits.delete(itemId);
  const node = await getBookmarkById(itemId); if (node) pendingEdits.set(itemId, {id: node.id, title: node.title, url: node.url || null});
}
export async function saveMoveForUndo(itemIds: string | string[]) {
  pendingMoves.clear(); const action: Extract<UndoAction, {type: 'move'}> = {type: 'move',items: [],timestamp: 0};
  for (const id of Array.isArray(itemIds) ? itemIds : [itemIds]) {
    const node = await getBookmarkById(id);
    if (!node) continue;
    const item: OriginalLocation = {id,originalParentId:node.parentId,originalIndex:node.index};
    if (!node.url && node.parentId === ROOT_FOLDER_ID) item.linked = undoSync.isLinkedRoot(id);
    pendingMoves.set(id, {action,item,committed:false});
  }
}
export async function saveCreateFolderFromSelectedForUndo(folderId: string, originalItemsData: OriginalLocation[]) {
  const moved: OriginalLocation[] = [];
  for (const item of originalItemsData) {
    try { if ((await chrome.bookmarks.get(item.id))[0]?.parentId === folderId) moved.push(item); } catch { /* A removed item cannot be undone. */ }
  }
  pushToUndoStack({type: 'createFolderFromSelected', folderId, originalItems: moved});
}
async function restoreBookmarkData(data: DeletedBookmark, parentId?: string): Promise<{ node: Bookmark | null; complete: boolean }> {
  try {
    let created: Bookmark | undefined;
    if (data.restoredId) { try { created = (await chrome.bookmarks.get(data.restoredId))[0]; } catch { data.restoredId = undefined; } }
    if (!created) {
      const details: chrome.bookmarks.CreateDetails = { parentId: parentId || data.parentId || ROOT_FOLDER_ID, title: data.title, index: data.index };
      if (data.url) details.url = data.url;
      created = await chrome.bookmarks.create(details); data.restoredId = created.id;
      invalidateBookmarkSnapshot();
    }
    let complete = true;
    if (!data.url && data.iconName && data.iconName !== DEFAULT_FOLDER_ICON) complete = await setFolderIconName(created.id, data.iconName);
    for (const child of data.children) {
      const restored = await restoreBookmarkData(child, created.id);
      if (!restored.complete) { complete = false; break; }
    }
    return { node: created, complete };
  } catch (error) { console.error('Error restoring bookmark:', error); return { node: null, complete: false }; }
}
function sortLocations<T extends { originalParentId?: string; originalIndex?: number }>(items: T[]): T[] {
  return [...items].sort((a,b) => a.originalParentId === b.originalParentId ? (a.originalIndex ?? 0) - (b.originalIndex ?? 0) : 0);
}
async function restoreOriginalLocation(item: OriginalLocation): Promise<void> {
  const current = (await chrome.bookmarks.get(item.id))[0];
  if (!current) throw new Error('Bookmark no longer exists');
  const parentId = item.originalParentId || ROOT_FOLDER_ID;
  let index = item.originalIndex;
  if (index !== undefined) {
    const children = await chrome.bookmarks.getChildren(parentId);
    const sameParent = current.parentId === parentId;
    const finalIndex = Math.max(0, Math.min(index, children.length - (sameParent ? 1 : 0)));
    // Chrome evaluates the destination before removing the source from the same folder.
    index = sameParent && (current.index ?? 0) < finalIndex ? finalIndex + 1 : finalIndex;
  }
  await chrome.bookmarks.move(item.id, {parentId,index});
  invalidateBookmarkSnapshot();
}
export async function performUndo(): Promise<UndoResult> {
  cleanExpiredUndoActions();
  const action = popFromUndoStack();
  if (!action) return {success:false,message:'Nothing to undo'};
  if (isUndoExpired(action)) return {success:false,message:'Undo expired'};
  let completed = 0, failures = 0;
  const restoredItemIds: string[] = [];
  try {
    switch (action.type) {
      case 'delete': {
        let remaining: DeletedBookmark[] = [];
        const ordered = [...action.items].sort((a,b) => a.parentId === b.parentId ? (a.index ?? 0) - (b.index ?? 0) : 0);
        for (let index = 0; index < ordered.length; index++) {
          const result = await restoreBookmarkData(ordered[index]);
          if (result.node) { completed++; restoredItemIds.push(result.node.id); }
          if (!result.complete) {
            // A later sibling inserted first would shift again when the earlier item is retried.
            remaining = ordered.slice(index);
            failures++;
            break;
          }
        }
        // Tell Raindrop sync which restored item replaces which deleted one, and
        // put synced folders back into the synced group.
        const change: UndoSyncChange = { pairs: [], link: [], unlink: [] };
        const collect = (data: DeletedBookmark) => {
          if (!data.restoredId) return;
          change.pairs.push([data.id, data.restoredId]);
          if (data.linked) change.link.push(data.restoredId);
          data.children.forEach(collect);
        };
        ordered.slice(0, ordered.length - remaining.length).forEach(collect);
        if (change.pairs.length) undoSync.afterUndo(change);
        const total = action.items.length;
        const name = action.items[0]?.title || (!action.items[0]?.url ? 'Folder' : 'Bookmark');
        action.items = remaining;
        if (failures) requeueUndoAction(action);
        return {success:completed > 0,partial:failures > 0,restoredItemIds,
          message: failures ? `Restored ${completed} of ${total} items; undo incomplete` : total === 1 ? `Restored "${name}"` : `Restored ${completed} items`};
      }
      case 'create': {
        const remaining: typeof action.items = [];
        for (const item of action.items) { if (await deleteBookmark(item.id)) completed++; else { remaining.push(item); failures++; } }
        action.items = remaining;
        break;
      }
      case 'edit': {
        const remaining: typeof action.items = [];
        for (const item of action.items) {
          try { await chrome.bookmarks.update(item.id, item.url ? {title:item.title,url:item.url} : {title:item.title}); invalidateBookmarkSnapshot(); completed++; }
          catch { remaining.push(item); failures++; }
        }
        action.items = remaining;
        break;
      }
      case 'move': {
        // Invert the actual write sequence. Stop on failure so retries preserve the inverse order.
        const change: UndoSyncChange = { pairs: [], link: [], unlink: [] };
        while (action.items.length) {
          const item = action.items[action.items.length - 1];
          try {
            await restoreOriginalLocation(item);
            action.items.pop();
            completed++;
            // A top-level folder goes back into the group it was in.
            if (item.linked !== undefined && item.linked !== undoSync.isLinkedRoot(item.id)) {
              (item.linked ? change.link : change.unlink).push(item.id);
            }
          } catch { failures++; break; }
        }
        if (change.link.length || change.unlink.length) undoSync.afterUndo(change);
        break;
      }
      case 'createFolderFromSelected': {
        const ordered = sortLocations(action.originalItems);
        let remaining: OriginalLocation[] = [];
        for (let index = 0; index < ordered.length; index++) {
          try { await restoreOriginalLocation(ordered[index]); completed++; }
          catch {
            // Restoring later indexes before an earlier failed insertion would shift them on retry.
            remaining = ordered.slice(index);
            failures++;
            break;
          }
        }
        action.originalItems = remaining;
        // remove() rejects a nonempty folder. Never recursively remove children left after a partial move.
        try {
          const children = await chrome.bookmarks.getChildren(action.folderId);
          if (children.length === 0) { await chrome.bookmarks.remove(action.folderId); invalidateBookmarkSnapshot(); completed++; }
          else if (!failures) failures++;
        } catch { failures++; }
        break;
      }
    }
    if (failures) requeueUndoAction(action);
    const labels = {create: 'Creation undone',edit:'Edit undone',move:'Move undone',createFolderFromSelected:'Folder creation undone'};
    return {success: completed > 0,partial:failures > 0,message: failures ? `Undo incomplete (${completed} completed, ${failures} failed)` : labels[action.type]};
  } catch (error) { console.error('Undo failed:', error); requeueUndoAction(action); return {success:false,partial:completed > 0,message:'Undo failed'}; }
}
export function canUndo() { cleanExpiredUndoActions(); const action = peekUndoStack(); return action !== null && !isUndoExpired(action); }
// Remove search queries saved by versions that included extension search history.
export async function clearLegacySearchHistory() {
  try {
    await chrome.storage.local.remove('searchHistory');
  } catch (error) {
    console.error('Error removing legacy search history:', error);
  }
  localStorage.removeItem('searchHistory');
}

// ============================================
// THEME SYSTEM
// ============================================

export async function loadTheme() {
  try {
    const result = await chrome.storage.local.get('theme');
    const themeToApply = validateTheme(result.theme);
    applyTheme(themeToApply);
  } catch (error) {
    console.error('Error loading theme:', error);
    applyTheme(DEFAULT_THEME);
  }
}

export async function saveTheme(theme: string | null): Promise<boolean> {
  const requested = validateTheme(theme);
  return withSettingsLock(async () => {
    let previous = DEFAULT_THEME as string;
    try {
      previous = validateTheme((await chrome.storage.local.get('theme')).theme);
      await chrome.storage.local.set({ theme: requested });
      return true;
    } catch (error) {
      // A failed earlier choice must not overwrite a newer preview or choice.
      if (currentTheme === requested) applyTheme(previous);
      console.error('Error saving theme:', error);
      return false;
    }
  });
}

function renderTheme(theme: string | null) {
  const themeToRender = validateTheme(theme);
  if (themeToRender === 'default') {
    document.body.removeAttribute('data-theme');
  } else {
    document.body.setAttribute('data-theme', themeToRender);
  }
}

export function applyTheme(theme: string | null) {
  const themeToApply = validateTheme(theme);
  renderTheme(themeToApply);
  setCurrentTheme(themeToApply);
  updateThemePickerUI();
}

// Theme picker element reference (local to this module)
let themePicker: HTMLElement | null = null;

export function updateThemePickerUI() {
  if (!themePicker) return;

  const options = themePicker.querySelectorAll<HTMLElement>('.theme-option');
  options.forEach(option => {
    const theme = option.getAttribute('data-theme');
    const isActive = theme === currentTheme;
    option.setAttribute('aria-pressed', String(isActive));
    option.tabIndex = isActive ? 0 : -1;
    if (isActive) {
      option.classList.add('active');
    } else {
      option.classList.remove('active');
    }
  });
}

export function moveThemePickerSelection(key: string) {
  if (!themePicker?.classList.contains('active')) return;

  const options = Array.from(themePicker.querySelectorAll<HTMLElement>('.theme-option'));
  if (options.length === 0) return;

  const focusedIndex = options.indexOf(document.activeElement as HTMLElement);
  const activeIndex = options.findIndex(option => option.classList.contains('active'));
  const currentIndex = focusedIndex >= 0 ? focusedIndex : Math.max(activeIndex, 0);
  let nextIndex = currentIndex;

  if (key === 'ArrowRight' || key === 'ArrowDown') {
    nextIndex = (currentIndex + 1) % options.length;
  } else if (key === 'ArrowLeft' || key === 'ArrowUp') {
    nextIndex = (currentIndex - 1 + options.length) % options.length;
  } else if (key === 'Home') {
    nextIndex = 0;
  } else if (key === 'End') {
    nextIndex = options.length - 1;
  }

  const nextOption = options[nextIndex];
  const theme = nextOption.getAttribute('data-theme');

  applyTheme(theme);
  void saveTheme(theme);
  nextOption.focus({ preventScroll: true });
  nextOption.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function confirmThemePickerSelection() {
  if (!themePicker?.classList.contains('active')) return;

  const focusedOption = document.activeElement?.closest<HTMLElement>('.theme-option') || null;
  const option = themePicker.contains(focusedOption)
    ? focusedOption
    : themePicker.querySelector<HTMLElement>('.theme-option.active');
  if (!option) return;

  const theme = option.getAttribute('data-theme');
  applyTheme(theme);
  void saveTheme(theme);
  hideThemePicker();
}

export function showThemePicker(focusActiveTheme = false) {
  if (!themePicker) return;
  themePicker.classList.add('active');
  document.body.classList.add('theme-picker-open');

  if (focusActiveTheme) {
    const activeOption = themePicker.querySelector<HTMLElement>('.theme-option.active');
    activeOption?.focus({ preventScroll: true });
    activeOption?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

export function hideThemePicker() {
  if (!themePicker) return;
  renderTheme(currentTheme);
  if (themePicker.contains(document.activeElement)) {
    (document.activeElement as HTMLElement | null)?.blur();
  }
  themePicker.classList.remove('active');
  document.body.classList.remove('theme-picker-open');
}

export function isThemePickerOpen() {
  return Boolean(themePicker?.classList.contains('active'));
}

export function initThemePicker() {
  themePicker = document.getElementById('theme-picker');
  if (!themePicker) return;

  const options = themePicker.querySelectorAll<HTMLElement>('.theme-option');
  options.forEach(option => {
    option.addEventListener('mouseenter', () => {
      renderTheme(option.getAttribute('data-theme'));
    });
    option.addEventListener('mouseleave', () => {
      renderTheme(currentTheme);
    });
    option.addEventListener('click', () => {
      const theme = option.getAttribute('data-theme');
      applyTheme(theme);
      saveTheme(theme);
    });
  });

  document.addEventListener('click', (e) => {
    if (themePicker?.classList.contains('active') && !themePicker.contains(e.target as Node)) {
      hideThemePicker();
    }
  });

  updateThemePickerUI();
}

// ============================================
// FETCH PAGE TITLE
// ============================================

export async function fetchPageTitle(url: string) {
  try {
    if (url.startsWith('chrome://')) {
      const path = url.replace('chrome://', '').replace(/\/$/, '');
      return 'Chrome ' + (path.charAt(0).toUpperCase() + path.slice(1) || 'Page');
    }

    const normalizedUrl = url.match(/^https?:\/\//) ? url : 'https://' + url;

    const response = await fetch(normalizedUrl, {
      method: 'GET',
      headers: {
        'Accept': 'text/html'
      }
    });

    if (!response.ok) {
      return null;
    }

    const html = await response.text();

    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    if (titleMatch && titleMatch[1]) {
      const title = titleMatch[1].trim();
      if (title.length > 0) {
        return title;
      }
    }

    return null;
  } catch (error) {
    console.log('Could not fetch page title:', error instanceof Error ? error.message : String(error));
    return null;
  }
}

// ============================================
// COPY TO CLIPBOARD
// ============================================

export async function copyLinkToClipboard(url: string, successMessage: string | null = 'Link copied') {
  try {
    await navigator.clipboard.writeText(url);
    if (successMessage) showNotification(successMessage);
    return true;
  } catch (error) {
    console.error('Failed to copy link:', error);
    const textArea = document.createElement('textarea');
    textArea.value = url;
    textArea.style.position = 'fixed';
    textArea.style.opacity = '0';
    document.body.appendChild(textArea);
    textArea.select();
    try {
      document.execCommand('copy');
      if (successMessage) showNotification(successMessage);
      return true;
    } catch (err) {
      console.error('Fallback copy failed:', err);
      return false;
    }
    finally {
      document.body.removeChild(textArea);
    }
  }
}
