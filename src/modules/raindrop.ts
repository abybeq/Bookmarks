// ============================================
// RAINDROP SYNC: NEW TAB PAGE SIDE
// The page only shows sync and sends requests; the background service does
// the work (src/sync/service.ts). Pieces reused from the existing UI:
//   - the More bar button style (Raindrop sits next to Import and Export)
//   - the context menu look for the Raindrop menu and folder actions
//   - the delete dialog layout for questions with two answers
// ============================================
import { required } from '../dom';
import { STATUS_KEY, DISCONNECTED, type SyncStatus } from '../sync/store';
import type { RaindropMessage, RaindropReply } from '../sync/messages';
import { showNotification, getFolderIconSvg, prepareFolderIcons } from './utils';
import { getFolderIconName } from './storage';

let status: SyncStatus = DISCONNECTED;
let onChange: (() => void) | null = null;

export function getRaindropStatus() { return status; }
export function isRaindropConnected() { return status.connected; }
/** Linked top-level folder: shows a cloud and the "Remove from Raindrop" action. */
export function isRaindropFolder(id: string) { return status.connected && status.linkedFolderIds.includes(id); }
export function isRaindropUnsorted(id: string) { return status.unsortedFolderId === id; }

async function send(message: RaindropMessage): Promise<RaindropReply> {
  try { return await chrome.runtime.sendMessage(message) as RaindropReply; }
  catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    // No listener: the files on disk were updated, but the browser still runs the
    // old background script (or this tab belongs to an earlier load). A reload fixes it.
    if (/Receiving end does not exist|context invalidated/i.test(text)) {
      return { ok: false, error: 'Reload the extension in chrome://extensions, then reopen this tab' };
    }
    return { ok: false, error: text };
  }
}

// ---------- Status line next to "N bookmarks" ----------

/** Short quiet text for the breadcrumb, or null when there is nothing to say. */
export function getRaindropStatusText(): { text: string; title?: string; action?: 'sync' | 'connect' | 'confirm' } | null {
  if (!status.connected) return null;
  switch (status.phase) {
    case 'syncing': return { text: 'Syncing…' };
    case 'signin': return { text: 'Sign in to Raindrop', action: 'connect' };
    case 'confirm': return { text: 'Sync paused', title: 'Sync wants to delete many bookmarks', action: 'confirm' };
    case 'error': return { text: 'Sync failed', title: status.error, action: 'sync' };
    default: return status.lastSyncAt
      ? { text: 'Synced', title: `Last synced ${new Date(status.lastSyncAt).toLocaleString()}` }
      : null;
  }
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
  showNotification(reply.ok ? 'Connected to Raindrop' : reply.error || 'Could not connect to Raindrop');
}

async function syncNow() {
  const reply = await send({ type: 'raindrop:sync', reason: 'manual' });
  if (!reply.ok) showNotification(reply.error || 'Sync failed');
}

async function disconnect() {
  const reply = await send({ type: 'raindrop:disconnect' });
  showNotification(reply.ok ? 'Disconnected from Raindrop' : reply.error || 'Could not disconnect');
}

export async function addFolderToRaindrop(folderId: string) {
  const reply = await send({ type: 'raindrop:link', folderId });
  if (!reply.ok) showNotification(reply.error || 'Could not add to Raindrop');
}

export async function removeFolderFromRaindrop(folderId: string, title: string) {
  await prepareFolderIcons([getFolderIconName(folderId)]);
  const answer = await askChoice({
    icon: getFolderIconSvg(getFolderIconName(folderId)),
    title: `Remove ${title} from Raindrop?`,
    text: 'The folder stays in your browser.',
    keep: 'Keep in Raindrop',
    danger: 'Delete in Raindrop'
  });
  if (!answer) return;
  const reply = await send({ type: 'raindrop:unlink', folderId, deleteInRaindrop: answer === 'danger' });
  if (!reply.ok) showNotification(reply.error || 'Could not remove from Raindrop');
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
  await prepareFolderIcons(['trash-can']);
  const answer = await askChoice({ icon: getFolderIconSvg('trash-can'), title: `Delete ${total} bookmarks?`, text, keep: 'Keep', danger: 'Delete' });
  if (!answer) return;
  await send({ type: 'raindrop:resolve', confirm: answer === 'danger' });
}

// ---------- Question dialog (same layout as the delete dialog) ----------

let settleChoice: ((answer: 'keep' | 'danger' | null) => void) | null = null;

function askChoice(options: { icon: string; title: string; text: string; keep: string; danger: string }): Promise<'keep' | 'danger' | null> {
  settleChoice?.(null);
  const overlay = required('choice-modal-overlay');
  required('choice-modal-icon').innerHTML = options.icon;
  required('choice-modal-title').textContent = options.title;
  required('choice-modal-description').textContent = options.text;
  const keep = required<HTMLButtonElement>('choice-keep-btn');
  const danger = required<HTMLButtonElement>('choice-danger-btn');
  keep.textContent = options.keep;
  danger.textContent = options.danger;
  const returnFocus = document.activeElement as HTMLElement | null;
  overlay.classList.add('active');
  setTimeout(() => keep.focus(), 50);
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
        (document.activeElement === keep ? danger : keep).focus();
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        finish(document.activeElement === danger ? 'danger' : 'keep');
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
  required('raindrop-sync-now').addEventListener('click', () => void syncNow());
  required('raindrop-disconnect').addEventListener('click', () => void disconnect());

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[STATUS_KEY]) return;
    const previous = status;
    status = (changes[STATUS_KEY].newValue as SyncStatus | undefined) ?? DISCONNECTED;
    onChange?.();
    if (status.phase === 'confirm' && previous.phase !== 'confirm' && document.visibilityState === 'visible') void askAboutLargeDeletion();
  });

  void chrome.storage.local.get(STATUS_KEY).then(result => {
    status = (result[STATUS_KEY] as SyncStatus | undefined) ?? DISCONNECTED;
    if (!status.connected) return;
    onChange?.();
    // Opening a tab is one of the moments to check Raindrop for news.
    void send({ type: 'raindrop:sync', reason: 'open' });
    if (status.phase === 'confirm') void askAboutLargeDeletion();
  });
}
