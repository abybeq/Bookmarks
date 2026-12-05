// ============================================
// RAINDROP SYNC: SAVED DATA
// Three keys in chrome.storage.local (visible only to this extension):
//   raindropAuth   — tokens from sign-in
//   raindropState  — the link between browser items and Raindrop items
//   raindropStatus — small summary the new tab page reads (connected,
//                    syncing, last sync time, linked folder ids)
// ============================================
import { emptySyncState, type SyncState } from './types';

export const AUTH_KEY = 'raindropAuth';
export const STATE_KEY = 'raindropState';
export const STATUS_KEY = 'raindropStatus';

export interface AuthTokens {
  accessToken: string;
  /** Missing for a Raindrop test token, which does not expire. */
  refreshToken?: string;
  /** Milliseconds since 1970. */
  expiresAt?: number;
}

export type SyncPhase = 'idle' | 'syncing' | 'error' | 'signin' | 'confirm';

export interface SyncStatus {
  connected: boolean;
  phase: SyncPhase;
  lastSyncAt?: number;
  error?: string;
  /** Set while sync waits for a yes to a large deletion. */
  pendingDeletion?: { inBrowser: number; inRaindrop: number };
  /** Linked top-level folders. The page shows them in their own group at the top. */
  linkedFolderIds: string[];
  /** The browser folder mirroring Raindrop's Unsorted: pinned first, cannot be moved, renamed or deleted. */
  unsortedFolderId?: string;
  /** Folders of shared collections this account can only read: pinned like Unsorted. */
  readOnlyFolderIds?: string[];
}

export const DISCONNECTED: SyncStatus = { connected: false, phase: 'idle', linkedFolderIds: [] };

export async function loadAuth(): Promise<AuthTokens | null> {
  const value = (await chrome.storage.local.get(AUTH_KEY))[AUTH_KEY] as AuthTokens | undefined;
  return value && typeof value.accessToken === 'string' ? value : null;
}
export async function saveAuth(tokens: AuthTokens | null) {
  if (tokens) await chrome.storage.local.set({ [AUTH_KEY]: tokens });
  else await chrome.storage.local.remove(AUTH_KEY);
}

export async function loadState(): Promise<SyncState> {
  const value = (await chrome.storage.local.get(STATE_KEY))[STATE_KEY] as (SyncState & { ignored?: number[] }) | undefined;
  if (!value || value.version !== 1) return emptySyncState();
  // Earlier builds kept a list of collections hidden after "Keep in Raindrop".
  // Now every Raindrop collection is shown, so that list is dropped and those
  // collections come back as folders on the next sync.
  delete value.ignored;
  return value;
}
export async function saveState(state: SyncState | null) {
  if (state) await chrome.storage.local.set({ [STATE_KEY]: state });
  else await chrome.storage.local.remove(STATE_KEY);
}

export async function loadStatus(): Promise<SyncStatus> {
  const value = (await chrome.storage.local.get(STATUS_KEY))[STATUS_KEY] as SyncStatus | undefined;
  return value && typeof value.connected === 'boolean' ? value : DISCONNECTED;
}
export async function saveStatus(status: SyncStatus) {
  await chrome.storage.local.set({ [STATUS_KEY]: status });
}
