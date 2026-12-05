// ============================================
// RAINDROP SYNC: BACKGROUND SERVICE
// Runs in the extension's service worker, so sync works even when no new tab
// is open. Every job goes through one queue: two syncs never run at once.
//
// When sync runs:
//   - every minute (chrome.alarms), quick: only collections whose Raindrop
//     markers changed are downloaded, so a check with no news costs 4 requests
//   - when a new tab opens or comes back into view, quick (at most every 15 s)
//   - on Sync now, quick, with "Syncing…" on screen
//   - after connecting and once an hour, everything is downloaded
//   - half a second after a browser edit, push only (no download)
// ============================================
import { ROOT_FOLDER_ID } from '../modules/state';
import { reconcile, unlinkFolder, renameLocalIds, keepInsteadOfDeleting, RemoteNotFoundError } from './engine';
import { RaindropApi, RaindropAuthError } from './raindropApi';
import { renewTokens, signIn } from './auth';
import {
  DISCONNECTED, loadAuth, loadState, loadStatus, saveAuth, saveState, saveStatus, type AuthTokens, type SyncStatus
} from './store';
import type { BookmarksPort, SyncState } from './types';
import { UNSORTED_ID } from './types';
import type { RaindropMessage, RaindropReply } from './messages';

const ALARM = 'raindrop-sync';
// Waits this long after the last browser edit, so a drag or a multi-select
// move goes out as one push.
const PUSH_DELAY_MS = 500;
// A quick check costs about 4 of Raindrop's 120 requests a minute.
const ALARM_MINUTES = 1;
const OPEN_SYNC_MIN_GAP_MS = 15_000;
const RENEW_BEFORE_MS = 24 * 60 * 60 * 1000;


const bookmarks: BookmarksPort = {
  getTree: () => chrome.bookmarks.getTree(),
  create: details => chrome.bookmarks.create(details),
  update: (id, changes) => chrome.bookmarks.update(id, changes),
  move: (id, destination) => chrome.bookmarks.move(id, destination),
  remove: id => chrome.bookmarks.remove(id),
  removeTree: id => chrome.bookmarks.removeTree(id)
};

// Requests run in parallel, so several may ask for a new token at the same
// moment. They all share one renewal instead of each sending its own.
let renewing: Promise<string | null> | null = null;
function renewOnce(): Promise<string | null> {
  renewing ??= (async () => {
    try {
      const auth = await loadAuth();
      const renewed = auth ? await renewTokens(auth) : null;
      if (renewed) await saveAuth(renewed);
      return renewed?.accessToken ?? null;
    } finally { renewing = null; }
  })();
  return renewing;
}

const api = new RaindropApi({
  async get() {
    if (renewing) { const token = await renewing; if (token) return token; }
    const auth = await loadAuth();
    if (!auth) return null;
    if (auth.expiresAt && auth.expiresAt - Date.now() < RENEW_BEFORE_MS) {
      const renewed = await renewOnce();
      if (renewed) return renewed;
    }
    return auth.accessToken;
  },
  renew: renewOnce
});

// ---------- Queue ----------
let queue: Promise<unknown> = Promise.resolve();
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const result = queue.then(job, job);
  queue = result.catch(() => {});
  return result;
}

/**
 * Takes a top-level folder out of the synced group: deletes its collection in
 * Raindrop (bookmarks go to Raindrop Trash) and forgets the link. The browser
 * folder stays. Trash is remembered so Undo can bring the same items back.
 */
async function stopSyncing(state: SyncState, folderId: string) {
  const entry = state.collections[folderId];
  if (entry && (entry.readOnly || entry.remoteId === UNSORTED_ID)) throw new Error("This folder can't be removed");
  if (entry) {
    try { await api.deleteCollection(entry.remoteId); }
    catch (error) { if (!(error instanceof RemoteNotFoundError)) throw error; }
  }
  unlinkFolder(state, folderId, Date.now());
}

async function updateStatus(changes: Partial<SyncStatus>, state?: SyncState) {
  const status = { ...(await loadStatus()), ...changes };
  if (state) {
    status.linkedFolderIds = [...state.roots];
    status.unsortedFolderId = Object.values(state.collections).find(entry => entry.remoteId === UNSORTED_ID)?.localId;
    status.readOnlyFolderIds = Object.values(state.collections).filter(entry => entry.readOnly).map(entry => entry.localId);
  }
  await saveStatus(status);
  return status;
}

interface RunOptions {
  /** Set after the user confirmed a large deletion. */
  allowLargeDeletion?: boolean;
  /** Download only collections that changed in Raindrop. */
  quick?: boolean;
  /** A background check: no "Syncing…" label. */
  quiet?: boolean;
}

/** One sync run, full or push. Always saves what was done, even on failure. */
async function run(mode: 'full' | 'push', { allowLargeDeletion = false, quick = false, quiet = false }: RunOptions = {}) {
  if (!await loadAuth()) return;
  const state = await loadState();
  const before = await loadStatus();
  if (before.phase === 'confirm' && !allowLargeDeletion) return; // waits for the user's answer
  // "Syncing…" is for runs the user started. Background checks run quietly:
  // most find nothing, and a label blinking every minute would be noise.
  if (mode === 'full' && !quiet) await updateStatus({ phase: 'syncing', error: undefined });
  try {
    const result = await reconcile({
      local: bookmarks, remote: api, state, rootFolderId: ROOT_FOLDER_ID, mode, allowLargeDeletion, quick,
      checkpoint: () => saveState(state)
    });
    await saveState(state);
    if (result.outcome === 'needs-confirm') {
      await updateStatus({ phase: 'confirm', pendingDeletion: result.pendingDeletion }, state);
    } else {
      await updateStatus({
        phase: 'idle', error: undefined, pendingDeletion: undefined,
        ...(mode === 'full' ? { lastSyncAt: Date.now() } : {})
      }, state);
    }
  } catch (error) {
    await saveState(state);
    console.error('Raindrop sync failed:', error);
    if (error instanceof RaindropAuthError) await updateStatus({ phase: 'signin', error: 'Sign in to Raindrop again' }, state);
    else await updateStatus({ phase: 'error', error: error instanceof Error ? error.message : String(error) }, state);
  }
}

// ---------- Browser edits ----------
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let connected = false;
function schedulePush() {
  if (!connected) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { pushTimer = null; void enqueue(() => run('push')); }, PUSH_DELAY_MS);
}

let signingIn: Promise<AuthTokens> | null = null;

async function handle(message: RaindropMessage): Promise<RaindropReply> {
  switch (message.type) {
    case 'raindrop:connect': {
      // A second click while the sign-in window is open waits for that window
      // instead of asking the browser for another one (it allows only one).
      if (signingIn) { await signingIn; return { ok: true }; }
      signingIn = signIn();
      const tokens = await signingIn.finally(() => { signingIn = null; });
      await saveAuth(tokens);
      await saveState(null);
      connected = true;
      await saveStatus({ ...DISCONNECTED, connected: true, phase: 'syncing' });
      await chrome.alarms.create(ALARM, { periodInMinutes: ALARM_MINUTES });
      await enqueue(() => run('full'));
      return { ok: true };
    }
    case 'raindrop:sync': {
      if (message.reason === 'open') {
        const status = await loadStatus();
        if (status.lastSyncAt && Date.now() - status.lastSyncAt < OPEN_SYNC_MIN_GAP_MS) return { ok: true };
      }
      // Sync now is quick too: reading every collection of a big account costs
      // more than half of Raindrop's per-minute limit, and the hourly full
      // download is the safety net either way.
      await enqueue(() => run('full', { quick: true, quiet: message.reason === 'open' }));
      return { ok: true };
    }
    case 'raindrop:disconnect': {
      await enqueue(async () => {
        // Raindrop is the main copy, so its folders leave this browser on
        // Disconnect and come back on the next sign-in (no duplicates). First
        // send the last browser edits. If that fails for a reason other than
        // sign-in, stop: removing the folders would lose those edits.
        if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
        await run('push');
        if ((await loadStatus()).phase === 'error') throw new Error('Could not sync first');
        connected = false;
        const state = await loadState();
        for (const folderId of state.roots) {
          const [folder] = await chrome.bookmarks.get(folderId).catch(() => []);
          if (folder && !folder.url && folder.parentId === ROOT_FOLDER_ID) await chrome.bookmarks.removeTree(folderId).catch(() => {});
        }
        await chrome.alarms.clear(ALARM);
        await saveAuth(null);
        await saveState(null);
        await saveStatus(DISCONNECTED);
      });
      return { ok: true };
    }
    case 'raindrop:link': {
      await enqueue(async () => {
        const [folder] = await chrome.bookmarks.get(message.folderId);
        if (!folder || folder.url || folder.parentId !== ROOT_FOLDER_ID) throw new Error('Only top-level folders can sync');
        const state = await loadState();
        if (!state.roots.includes(folder.id)) state.roots.push(folder.id);
        await saveState(state);
        await updateStatus({}, state);
        await run('push');
      });
      return { ok: true };
    }
    case 'raindrop:unlink': {
      await enqueue(async () => {
        const state = await loadState();
        // Taking a folder out of the synced group deletes its collection in
        // Raindrop (bookmarks go to Raindrop Trash). The browser folder stays.
        await stopSyncing(state, message.folderId);
        await saveState(state);
        await updateStatus({}, state);
      });
      return { ok: true };
    }
    case 'raindrop:restore': {
      await enqueue(async () => {
        const state = await loadState();
        renameLocalIds(state, message.pairs);
        for (const folderId of message.unlink) {
          if (state.roots.includes(folderId)) await stopSyncing(state, folderId);
        }
        for (const folderId of message.link) {
          const [folder] = await chrome.bookmarks.get(folderId).catch(() => []);
          if (folder && !folder.url && folder.parentId === ROOT_FOLDER_ID && !state.roots.includes(folderId)) state.roots.push(folderId);
        }
        await saveState(state);
        await updateStatus({}, state);
        await run('push');
      });
      return { ok: true };
    }
    case 'raindrop:resolve': {
      await enqueue(async () => {
        if (!message.confirm) {
          // "Keep": nothing is deleted; the next sync restores the missing side.
          const state = await loadState();
          const remoteData = await api.fetchAll();
          const localIds = new Set<string>();
          const walk = (node: chrome.bookmarks.BookmarkTreeNode) => { localIds.add(node.id); node.children?.forEach(walk); };
          (await chrome.bookmarks.getTree()).forEach(walk);
          keepInsteadOfDeleting(state, remoteData, localIds);
          await saveState(state);
        }
        await updateStatus({ phase: 'idle', pendingDeletion: undefined });
        await run('full', { allowLargeDeletion: true });
      });
      return { ok: true };
    }
  }
}

/** Wires sync into the service worker. Call once at startup. */
export function initRaindropSync() {
  chrome.runtime.onMessage.addListener((message: RaindropMessage, _sender, reply: (answer: RaindropReply) => void) => {
    if (typeof message?.type !== 'string' || !message.type.startsWith('raindrop:')) return false;
    handle(message).then(reply, error => {
      console.error('Raindrop action failed:', error);
      reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
    });
    return true; // the reply comes later
  });

  chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === ALARM) void enqueue(() => run('full', { quick: true, quiet: true })); });

  for (const event of [chrome.bookmarks.onCreated, chrome.bookmarks.onRemoved, chrome.bookmarks.onChanged,
    chrome.bookmarks.onMoved, chrome.bookmarks.onChildrenReordered]) {
    (event as chrome.events.Event<() => void>).addListener(schedulePush);
  }

  // Keep the flag in step with the saved sign-in, whoever writes it.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && 'raindropAuth' in changes) connected = Boolean(changes.raindropAuth.newValue);
  });

  // A restarted service worker forgets variables: read the saved status again.
  void loadAuth().then(async auth => {
    connected = Boolean(auth);
    // Older versions checked every 5 minutes; switch them to the new interval.
    const alarm = connected ? await chrome.alarms.get(ALARM) : undefined;
    if (connected && alarm?.periodInMinutes !== ALARM_MINUTES) await chrome.alarms.create(ALARM, { periodInMinutes: ALARM_MINUTES });
  });
}
