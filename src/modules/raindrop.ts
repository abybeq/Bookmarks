// ============================================
// RAINDROP SYNC: NEW TAB PAGE SIDE
// The page only shows sync and sends requests; the background service does
// the work (src/sync/service.ts). Pieces reused from the existing UI:
//   - the More bar button style (Raindrop sits next to Import and Export)
//   - the context menu look for the Raindrop menu and folder actions
//   - the delete dialog layout for questions with two answers
// ============================================
import { required } from '../dom';
import { ROOT_FOLDER_ID } from './state';
import { STATE_KEY, STATUS_KEY, DISCONNECTED, type SyncStatus } from '../sync/store';
import { LARGE_DELETION_LIMIT, type SyncState } from '../sync/types';
import type { RaindropMessage, RaindropReply } from '../sync/messages';
import { showNotification, toastName } from './utils';
import { setFixedFolderIcon, setUndoSyncHooks } from './storage';

let status: SyncStatus = DISCONNECTED;
let onChange: (() => void) | null = null;

export function getRaindropStatus() { return status; }
export function isRaindropConnected() { return status.connected; }
/** Linked top-level folder: sits in the synced group and has "Stop syncing". */
export function isRaindropFolder(id: string) { return status.connected && status.linkedFolderIds.includes(id); }
export function isRaindropUnsorted(id: string) { return status.connected && status.unsortedFolderId === id; }
/**
 * The Raindrop collection behind a synced folder (top-level or nested), or
 * undefined for a local folder or one not created in Raindrop yet. Read from
 * the saved sync state, which the background keeps up to date.
 */
export async function raindropCollectionIdOf(id: string): Promise<number | undefined> {
  if (!status.connected) return undefined;
  const state = (await chrome.storage.local.get(STATE_KEY))[STATE_KEY] as SyncState | undefined;
  return state?.collections[id]?.remoteId;
}

/** Opens the folder's collection in the Raindrop web app, in a new tab. */
export async function openFolderInRaindrop(id: string) {
  const collectionId = await raindropCollectionIdOf(id);
  if (collectionId === undefined) return;
  await chrome.tabs.create({ url: `https://app.raindrop.io/my/${collectionId}` });
}

/** Unsorted and read-only collections: cannot be dragged, renamed or deleted. */
export function isPinnedFolder(id: string) {
  return status.connected && (status.unsortedFolderId === id || Boolean(status.readOnlyFolderIds?.includes(id)));
}

/**
 * The synced top-level folder that holds this item (or is it), else null.
 * Walks up through the item's parents.
 */
export async function syncedRootOf(id: string): Promise<string | null> {
  if (!status.connected) return null;
  let current: string | undefined = id;
  for (let depth = 0; current && depth < 100; depth++) {
    if (status.linkedFolderIds.includes(current)) return current;
    const [node]: chrome.bookmarks.BookmarkTreeNode[] = await chrome.bookmarks.get(current).catch(() => []);
    if (!node?.parentId || node.parentId === ROOT_FOLDER_ID) return null;
    current = node.parentId;
  }
  return null;
}

/** Browser index right after the last synced top-level folder: the end of the synced group. */
export async function syncedGroupEnd(): Promise<number> {
  const children = await chrome.bookmarks.getChildren(ROOT_FOLDER_ID);
  let end = 0;
  children.forEach((child, index) => { if (status.linkedFolderIds.includes(child.id)) end = index + 1; });
  return end;
}

/**
 * Moves a folder between the groups right away, before the background confirms.
 * Without this the row would render in its old group first and jump a moment later.
 */
export function setFolderLinkedLocally(folderId: string, linked: boolean, { noRequest = false } = {}) {
  // noRequest: no message follows (the next push makes the change), so there
  // is no answer to wait for; the change holds until the status agrees.
  pendingGroups.set(folderId, { linked, settled: noRequest, at: Date.now() });
  status = withPendingGroups(rawStatus);
}

// ---------- Group changes shown before the background confirms them ----------
// The background writes its status after every sync run, and a run that was
// already going when a folder changed group still lists the old groups. Taking
// that status as is made the folder jump back for a moment and return later.
// So the page keeps its own list of group changes and lays it over every status
// until the background agrees, or until the request failed (then the folder
// goes back and a toast says so).
const pendingGroups = new Map<string, { linked: boolean; settled: boolean; at: number }>();
let rawStatus: SyncStatus = DISCONNECTED;
const PENDING_GROUP_MAX_MS = 60_000;

function withPendingGroups(next: SyncStatus): SyncStatus {
  if (!pendingGroups.size || !next.connected) return next;
  const ids = next.linkedFolderIds.filter(id => pendingGroups.get(id)?.linked !== false);
  for (const [id, change] of pendingGroups) if (change.linked && !ids.includes(id)) ids.push(id);
  return { ...next, linkedFolderIds: ids };
}

/** The background answered a group change. On failure the folder goes back to its group. */
function settleGroupChanges(folderIds: string[], ok: boolean) {
  for (const id of folderIds) {
    if (!ok) pendingGroups.delete(id);
    else { const change = pendingGroups.get(id); if (change) change.settled = true; }
  }
  status = withPendingGroups(rawStatus);
  if (!ok) onChange?.();
}

function applyStatus(next: SyncStatus) {
  rawStatus = next;
  // Forget changes the background now agrees with (after it answered), and
  // any that are a minute old in case an answer never came.
  for (const [id, change] of pendingGroups) {
    const agrees = next.linkedFolderIds.includes(id) === change.linked;
    if ((change.settled && agrees) || Date.now() - change.at > PENDING_GROUP_MAX_MS || !next.connected) pendingGroups.delete(id);
  }
  status = withPendingGroups(next);
  setFixedFolderIcon(status.connected ? status.unsortedFolderId : undefined, 'inbox');
}

async function send(message: RaindropMessage): Promise<RaindropReply> {
  try { return await chrome.runtime.sendMessage(message) as RaindropReply; }
  catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    // No listener: the files on disk were updated, but the browser still runs the
    // old background script (or this tab belongs to an earlier load). A reload fixes it.
    if (/Receiving end does not exist|context invalidated/i.test(text)) {
      return { ok: false, error: 'Reload the extension first' };
    }
    return { ok: false, error: text };
  }
}

/** Toasts hold about 30 characters. Longer error texts go to the console instead. */
function errorToast(error: string | undefined, fallback: string) {
  if (error && error.length > 30) console.warn('Raindrop:', error);
  showNotification(error && error.length <= 30 ? error : fallback);
}

/**
 * A group change failed and the folder went back to its group. The toast says
 * what failed and why in one line, so the jump back makes sense.
 */
function groupChangeFailedToast(action: string, error: string | undefined) {
  showNotification(error ? `${action}: ${error}` : action);
}

// ---------- Status at the right end of the "N bookmarks" row ----------
// Normally hidden: hovering the row shows "Synced 2m ago" and a Sync now button.
// Problems that need the person (failed sync, sign-in, paused sync) stay visible.

export interface RaindropStatusView {
  text: string;
  /** Button label and what it does. Disabled while a sync runs. */
  button?: { label: string; action: 'sync' | 'connect' | 'confirm'; disabled?: boolean };
  title?: string;
  /** Shown without hovering. */
  attention: boolean;
}

/** "just now", "2m ago", "3h ago", "2d ago". */
export function timeAgo(timestamp: number, now = Date.now()) {
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

export function getRaindropStatusView(): RaindropStatusView | null {
  if (!status.connected) return null;
  switch (status.phase) {
    // The time itself is the Sync now button; while it runs it reads "Syncing…".
    // A running sync (also the first one after signing in) stays visible without hovering.
    case 'syncing': return { text: '', button: { label: 'Syncing…', action: 'sync', disabled: true }, attention: true };
    case 'signin': return { text: '', button: { label: 'Sign in to Raindrop', action: 'connect' }, attention: true };
    case 'confirm': return { text: 'Sync paused', title: 'Sync wants to delete many bookmarks',
      button: { label: 'Review', action: 'confirm' }, attention: true };
    case 'error': return { text: 'Sync failed', title: status.error, button: { label: 'Sync now', action: 'sync' }, attention: true };
    default: return {
      text: '',
      title: status.lastSyncAt ? `Sync now. Last synced ${new Date(status.lastSyncAt).toLocaleString()}` : undefined,
      button: { label: status.lastSyncAt ? `Synced ${timeAgo(status.lastSyncAt)}` : 'Sync now', action: 'sync' }, attention: false
    };
  }
}

/** Keeps "2m ago" current: called when the pointer enters the row. */
export function refreshRaindropStatusTime(element: HTMLElement | null) {
  const button = element?.querySelector('.breadcrumb-sync-button[data-action="sync"]:not(:disabled)');
  if (button && status.phase === 'idle' && status.lastSyncAt) button.textContent = `Synced ${timeAgo(status.lastSyncAt)}`;
}

export function handleRaindropStatusClick(action: string | undefined) {
  if (action === 'sync') void syncNow();
  else if (action === 'connect') void connect();
  else if (action === 'confirm') void askAboutLargeDeletion();
}

// ---------- Actions ----------

async function connect() {
  showNotification('Connecting to Raindrop…');
  const reply = await send({ type: 'raindrop:connect' });
  if (reply.ok) showNotification('Connected to Raindrop');
  // The reason is shown in full: a failed sign-in is rare, and without the
  // reason nobody can tell which step broke.
  else showNotification(reply.error ? `Could not connect to Raindrop: ${reply.error}` : 'Could not connect to Raindrop');
}

async function syncNow() {
  const reply = await send({ type: 'raindrop:sync', reason: 'manual' });
  if (!reply.ok) errorToast(reply.error, 'Sync failed');
}

/**
 * Raindrop's logo, for the Disconnect question. Ids are prefixed so they do
 * not clash with other SVGs on the page; every reference points at them.
 */
const RAINDROP_LOGO_SVG = '<svg class="raindrop-logo" viewBox="0 0 38 31" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">'
  + '<defs><path id="raindrop-logo-a" d="M9.5.917a9.5 9.5 0 0 1 9.5 9.5v9.5H9.5a9.5 9.5 0 0 1 0-19z"/>'
  + '<path id="raindrop-logo-c" d="M0 19.917v-9.5l.004-.27a9.5 9.5 0 1 1 9.496 9.77H0z"/></defs>'
  + '<g fill="none" fill-rule="evenodd">'
  + '<path fill="#0B7ED0" d="M28.192 4.7c5.077 4.933 5.077 12.93 0 17.863-.17.165-.343.325-.519.479L19 31l-8.673-7.958c-.176-.154-.35-.314-.52-.479-5.076-4.932-5.076-12.93 0-17.863 5.077-4.933 13.309-4.933 18.385 0z"/>'
  + '<g transform="translate(0 11.083)"><mask id="raindrop-logo-b" fill="#fff"><use href="#raindrop-logo-a"/></mask>'
  + '<use fill="#2CD4ED" href="#raindrop-logo-a"/>'
  + '<path fill="#0DB4E2" d="M28.192-6.384c5.077 4.933 5.077 12.931 0 17.864-.17.165-.343.324-.519.478L19 19.917l-8.673-7.959c-.176-.154-.35-.313-.52-.478-5.076-4.933-5.076-12.93 0-17.864 5.077-4.933 13.309-4.933 18.385 0z" mask="url(#raindrop-logo-b)"/></g>'
  + '<g transform="translate(19 11.083)"><mask id="raindrop-logo-d" fill="#fff"><use href="#raindrop-logo-c"/></mask>'
  + '<use fill="#3169FF" href="#raindrop-logo-c"/>'
  + '<path fill="#3153FF" d="M9.192-6.384c5.077 4.933 5.077 12.931 0 17.864-.17.165-.343.324-.519.478L0 19.917l-8.673-7.959c-.176-.154-.35-.313-.52-.478-5.076-4.933-5.076-12.93 0-17.864 5.077-4.933 13.309-4.933 18.385 0z" mask="url(#raindrop-logo-d)"/></g>'
  + '</g></svg>';

async function disconnect() {
  const answer = await askChoice({
    icon: RAINDROP_LOGO_SVG,
    title: 'Disconnect Raindrop?',
    text: 'Synced folders will be removed from this browser. They stay in Raindrop.',
    danger: 'Disconnect'
  });
  if (answer !== 'danger') return;
  const reply = await send({ type: 'raindrop:disconnect' });
  if (reply.ok) showNotification('Disconnected from Raindrop'); else errorToast(reply.error, 'Could not disconnect');
}

/** Links (not folders) inside a bookmark folder, all levels down. */
export async function countLinks(id: string): Promise<number> {
  const [node] = await chrome.bookmarks.getSubTree(id).catch(() => []);
  const walk = (item?: chrome.bookmarks.BookmarkTreeNode): number =>
    !item ? 0 : item.url ? 1 : (item.children ?? []).reduce((sum, child) => sum + walk(child), 0);
  return walk(node);
}

/** "Sync" in the menu: more than 50 bookmarks wait for a yes. Drops do not ask. Returns false when dismissed. */
export async function confirmUpload(count: number): Promise<boolean> {
  if (count <= LARGE_DELETION_LIMIT) return true;
  // Every Raindrop question shows the Raindrop logo, so it is clear at a
  // glance which questions are about Raindrop.
  const answer = await askChoice({
    icon: RAINDROP_LOGO_SVG,
    title: `Upload ${count} bookmarks to Raindrop?`,
    text: 'They will be added to your Raindrop collections.',
    danger: 'Upload',
    calm: true
  });
  return answer === 'danger';
}

/** "Sync" in the menu, for one local folder or several selected ones. */
export async function addFoldersFromMenu(folderIds: string[]) {
  if (!folderIds.length) return;
  const links = (await Promise.all(folderIds.map(countLinks))).reduce((sum, count) => sum + count, 0);
  if (!await confirmUpload(links)) return;
  for (const id of folderIds) setFolderLinkedLocally(id, true);
  onChange?.(); // redraw now: the folders move to the synced group at once
  await addFoldersToRaindrop(folderIds);
}

/** Starts syncing top-level folders (after confirmUpload). One toast for all. */
export async function addFoldersToRaindrop(folderIds: string[], origins?: Map<string, { parentId: string; index: number }>) {
  let failed: string | undefined | null = null;
  for (const folderId of folderIds) {
    const reply = await send({ type: 'raindrop:link', folderId });
    if (!reply.ok) {
      failed = reply.error;
      // After a drag the folder goes back to where it was among the local folders.
      const origin = origins?.get(folderId);
      if (origin) await moveBack(folderId, origin);
    }
    settleGroupChanges([folderId], reply.ok);
  }
  if (failed !== null) groupChangeFailedToast('Could not start syncing', failed);
  else showNotification(folderIds.length === 1 ? 'Folder started syncing' : 'Folders started syncing');
}

/**
 * Asks before folders leave the synced group, because their collections are
 * then deleted in Raindrop. Returns true on "Delete".
 */
export async function confirmRaindropDeletion(folderIds: string[]): Promise<boolean> {
  if (!folderIds.length) return true;
  const titles = await Promise.all(folderIds.map(async id => (await chrome.bookmarks.get(id).catch(() => []))[0]?.title ?? ''));
  const links = (await Promise.all(folderIds.map(countLinks))).reduce((sum, count) => sum + count, 0);
  const one = folderIds.length === 1;
  // Plain wording: the folder is not lost, it only stops syncing. The text
  // still says what happens in Raindrop, and that bookmarks can be restored
  // from Trash there.
  const bookmarks = `${links} bookmark${links === 1 ? '' : 's'}`;
  const text = links === 0
    ? (one ? 'It stays here and is removed from Raindrop.' : 'They stay here and are removed from Raindrop.')
    : `${one ? 'It stays' : 'They stay'} here. In Raindrop, ${one ? 'its' : 'their'} ${bookmarks} ${links === 1 ? 'moves' : 'move'} to Trash.`;
  const answer = await askChoice({
    icon: RAINDROP_LOGO_SVG,
    title: one ? `Stop syncing ${toastName(titles[0])}?` : `Stop syncing ${folderIds.length} folders?`,
    text,
    // Red like Delete in other dialogs: the collection is removed in Raindrop.
    danger: 'Stop syncing'
  });
  return answer === 'danger';
}

/** Puts a folder back at a spot read before it moved. */
async function moveBack(folderId: string, origin: { parentId: string; index: number }) {
  const [node] = await chrome.bookmarks.get(folderId).catch(() => []);
  if (!node) return;
  // Within one folder the browser counts the target index before taking the
  // folder out, so moving it further down needs one more.
  const index = node.parentId === origin.parentId && (node.index ?? 0) < origin.index ? origin.index + 1 : origin.index;
  await chrome.bookmarks.move(folderId, { parentId: origin.parentId, index }).catch(() => {});
}

/** Deletes the collections of folders that left the synced group (after confirmRaindropDeletion). */
export async function deleteFoldersFromRaindrop(folderIds: string[], origins?: Map<string, { parentId: string; index: number }>) {
  let failed: string | undefined | null = null;
  for (const folderId of folderIds) {
    const reply = await send({ type: 'raindrop:unlink', folderId });
    if (!reply.ok) {
      failed = reply.error;
      // The folder still syncs, so it goes back to where it was before the drop
      // (a dragged folder may now sit among local folders, or inside one).
      const origin = origins?.get(folderId);
      if (origin) await moveBack(folderId, origin);
    }
    settleGroupChanges([folderId], reply.ok);
  }
  if (failed !== null) groupChangeFailedToast('Could not stop syncing', failed); else showNotification(folderIds.length === 1 ? 'Folder stopped syncing' : 'Folders stopped syncing');
}

/** "Stop syncing" in the menu, for one synced folder or several selected ones. */
export async function removeFoldersFromMenu(folderIds: string[]) {
  if (!folderIds.length || !await confirmRaindropDeletion(folderIds)) return;
  for (const id of folderIds) setFolderLinkedLocally(id, false);
  onChange?.(); // redraw now: the folders move to the local group at once
  await deleteFoldersFromRaindrop(folderIds);
}

async function askAboutLargeDeletion() {
  const pending = status.pendingDeletion;
  if (!pending) return;
  const total = pending.inBrowser + pending.inRaindrop;
  const text = pending.inRaindrop === 0
    ? 'They were deleted in Raindrop. Keep them to upload them back.'
    : pending.inBrowser === 0
      ? 'They were deleted here and will go to Raindrop Trash. Keep them to bring them back.'
      : `${pending.inBrowser} were deleted in Raindrop and ${pending.inRaindrop} here.`;
  const answer = await askChoice({ icon: RAINDROP_LOGO_SVG, title: `Delete ${total} bookmarks?`, text, keep: 'Keep', danger: 'Delete' });
  if (!answer) return;
  await send({ type: 'raindrop:resolve', confirm: answer === 'danger' });
}

// ---------- Question dialog (same layout as the delete dialog) ----------

let settleChoice: ((answer: 'keep' | 'danger' | null) => void) | null = null;

/**
 * Question dialog. Without `keep` it has one button, like the delete dialog:
 * clicking outside or Escape cancels.
 */
function askChoice(options: { icon: string; title: string; text: string; keep?: string; danger: string; calm?: boolean }): Promise<'keep' | 'danger' | null> {
  settleChoice?.(null);
  const overlay = required('choice-modal-overlay');
  required('choice-modal-icon').innerHTML = options.icon;
  required('choice-modal-title').textContent = options.title;
  required('choice-modal-description').textContent = options.text;
  const keep = required<HTMLButtonElement>('choice-keep-btn');
  const danger = required<HTMLButtonElement>('choice-danger-btn');
  keep.textContent = options.keep ?? '';
  keep.hidden = !options.keep;
  danger.textContent = options.danger;
  // A calm question (like uploading) shows its second answer without the red text.
  danger.classList.toggle('btn-danger', !options.calm);
  danger.classList.toggle('btn-neutral', Boolean(options.calm));
  const returnFocus = document.activeElement as HTMLElement | null;
  overlay.classList.add('active');
  // Same as the delete dialog: with one button, Enter confirms.
  setTimeout(() => (options.keep ? keep : danger).focus(), 50);
  return new Promise(resolve => {
    const finish = (answer: 'keep' | 'danger' | null) => {
      overlay.classList.remove('active');
      document.removeEventListener('keydown', onKey, true);
      overlay.removeEventListener('click', onClick);
      settleChoice = null;
      returnFocus?.focus?.({ preventScroll: true });
      resolve(answer);
    };
    const onClick = (event: MouseEvent) => {
      if (event.target === overlay) finish(null);
      else if (event.target === keep) finish('keep');
      else if (event.target === danger) finish('danger');
    };
    const onKey = (event: KeyboardEvent) => {
      // The open dialog owns the keyboard; list shortcuts must not run behind it.
      event.stopImmediatePropagation();
      if (event.key === 'Escape') { event.preventDefault(); finish(null); }
      else if (event.key === 'Tab' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (options.keep) (document.activeElement === keep ? danger : keep).focus();
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        finish(document.activeElement === danger || !options.keep ? 'danger' : 'keep');
      }
    };
    settleChoice = finish;
    overlay.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey, true);
  });
}

// ---------- Raindrop menu in the More bar ----------

/** Called by the More bar. Connects, or opens the menu with Sync now and Disconnect. */
export async function onRaindropButton(anchor: HTMLElement, fromKeyboard: boolean, showMenu: (anchor: HTMLElement, fromKeyboard: boolean) => void) {
  if (!status.connected) { await connect(); return; }
  showMenu(anchor, fromKeyboard);
}

export function initRaindrop(refresh: () => void) {
  onChange = refresh;
  // Undo puts synced folders back into the synced group and lets sync take
  // the same Raindrop items out of Trash instead of uploading copies.
  setUndoSyncHooks({
    isLinkedRoot: isRaindropFolder,
    afterUndo: change => {
      if (!status.connected) return;
      for (const id of change.link) setFolderLinkedLocally(id, true);
      for (const id of change.unlink) setFolderLinkedLocally(id, false);
      onChange?.();
      void send({ type: 'raindrop:restore', ...change }).then(reply => {
        settleGroupChanges([...change.link, ...change.unlink], reply.ok);
        if (!reply.ok) groupChangeFailedToast('Could not sync the undo', reply.error);
      });
    }
  });
  required('raindrop-sync-now').addEventListener('click', () => void syncNow());
  required('raindrop-disconnect').addEventListener('click', () => void disconnect());

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[STATUS_KEY]) return;
    const previous = status;
    applyStatus((changes[STATUS_KEY].newValue as SyncStatus | undefined) ?? DISCONNECTED);
    onChange?.();
    if (status.phase === 'confirm' && previous.phase !== 'confirm' && document.visibilityState === 'visible') void askAboutLargeDeletion();
  });

  void chrome.storage.local.get(STATUS_KEY).then(result => {
    applyStatus((result[STATUS_KEY] as SyncStatus | undefined) ?? DISCONNECTED);
    if (!status.connected) return;
    onChange?.();
    // Opening a tab, or coming back to it, is a moment to check Raindrop for
    // news. The background skips the check if one ran in the last 15 seconds.
    void send({ type: 'raindrop:sync', reason: 'open' });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && status.connected) void send({ type: 'raindrop:sync', reason: 'open' });
    });
    if (status.phase === 'confirm') void askAboutLargeDeletion();
  });
}
