import { escapeHtml, getChromePageIconSvg, getChromePageIcon, globeIconSvgHtml, getIconSvg } from '../modules/utils';

// ============================================
// FAVICON CACHE SYSTEM
// ============================================

const DEFAULT_FAVICON = 'icons/bookmark.svg';
const faviconCache = new Map<string, { dataUrl: string; timestamp: number }>();
const pendingFavicons = new Map<string, Promise<string>>();
const FAVICON_CACHE_DB_NAME = 'faviconCache';
const FAVICON_CACHE_STORE_NAME = 'favicons';
const FAVICON_CACHE_DB_VERSION = 2;
const FAVICON_CACHE_DURATION = 7 * 24 * 60 * 60 * 1000; // 7 days
let faviconCacheDB: IDBDatabase | null = null;
let faviconCacheInitialization: Promise<IDBDatabase | null> | null = null;

// Initialize IndexedDB for favicon caching
export async function initFaviconCache() {
  if (faviconCacheInitialization) return faviconCacheInitialization;
  faviconCacheInitialization = new Promise<IDBDatabase | null>((resolve) => {
    if (typeof indexedDB === 'undefined') { resolve(null); return; }
    let request: IDBOpenDBRequest;
    try { request = indexedDB.open(FAVICON_CACHE_DB_NAME, FAVICON_CACHE_DB_VERSION); } catch { resolve(null); return; }

    request.onerror = () => {
      console.warn('IndexedDB not available, using in-memory cache only');
      resolve(null);
    };
    request.onblocked = () => resolve(null);

    request.onsuccess = () => {
      faviconCacheDB = request.result;
      faviconCacheDB.onversionchange = () => { faviconCacheDB?.close(); faviconCacheDB = null; faviconCacheInitialization = null; };
      // Speed: read every saved favicon in one request and keep them in memory.
      // Before, each site asked IndexedDB separately after the first render, so
      // bookmark placeholders were drawn first and real icons popped in later.
      // Pages that wait for the cache (getCachedFavicon) wait for this read too.
      void warmMemoryCache(faviconCacheDB).then(() => resolve(faviconCacheDB));
    };

    request.onupgradeneeded = (event) => {
      const db = request.result;
      if (!db.objectStoreNames.contains(FAVICON_CACHE_STORE_NAME)) {
        db.createObjectStore(FAVICON_CACHE_STORE_NAME, { keyPath: 'domain' });
      } else {
        request.transaction!.objectStore(FAVICON_CACHE_STORE_NAME).clear();
      }
    };
  });
  return faviconCacheInitialization;
}

function isFreshEntry(entry: unknown): entry is { domain: string; dataUrl: string; timestamp: number } {
  if (!entry || typeof entry !== 'object') return false;
  const { domain, dataUrl, timestamp } = entry as Record<string, unknown>;
  return typeof domain === 'string' && typeof dataUrl === 'string' && typeof timestamp === 'number' &&
    timestamp <= Date.now() && Date.now() - timestamp < FAVICON_CACHE_DURATION;
}

// Same validity rules as a single-site read below. A failed read leaves the
// memory cache empty, and sites fall back to their own lookups as before.
function warmMemoryCache(db: IDBDatabase) {
  return new Promise<void>(resolve => {
    try {
      const request = db.transaction([FAVICON_CACHE_STORE_NAME], 'readonly').objectStore(FAVICON_CACHE_STORE_NAME).getAll();
      request.onsuccess = () => {
        for (const entry of request.result) {
          // A newer value written by this page while the read ran wins.
          if (isFreshEntry(entry) && !faviconCache.has(entry.domain)) {
            faviconCache.set(entry.domain, { dataUrl: entry.dataUrl, timestamp: entry.timestamp });
          }
        }
        resolve();
      };
      request.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// Get cached favicon from IndexedDB
export async function getCachedFavicon(domain: string) {
  const memoryEntry = faviconCache.get(domain);
  if (memoryEntry && Date.now() - memoryEntry.timestamp < FAVICON_CACHE_DURATION) return memoryEntry.dataUrl;
  faviconCache.delete(domain);

  // First paint can request icons before IndexedDB finishes opening.
  // Wait for the existing cache instead of fetching those icons again.
  if (faviconCacheInitialization) await faviconCacheInitialization;
  // The startup read may have just loaded this site into memory.
  const warmedEntry = faviconCache.get(domain);
  if (warmedEntry && Date.now() - warmedEntry.timestamp < FAVICON_CACHE_DURATION) return warmedEntry.dataUrl;
  if (!faviconCacheDB) return null;
  const db = faviconCacheDB;

  return new Promise<string | null>((resolve) => {
    try {
      const transaction = db.transaction([FAVICON_CACHE_STORE_NAME], 'readonly');
      const store = transaction.objectStore(FAVICON_CACHE_STORE_NAME);
      const request = store.get(domain);

      request.onsuccess = () => {
        const result = request.result;
        if (result && typeof result.timestamp === 'number' && result.timestamp <= Date.now() && typeof result.dataUrl === 'string' && Date.now() - result.timestamp < FAVICON_CACHE_DURATION) {
          faviconCache.set(domain, { dataUrl: result.dataUrl, timestamp: result.timestamp });
          resolve(result.dataUrl);
        } else {
          resolve(null);
        }
      };

      request.onerror = () => resolve(null);
    } catch (e) {
      resolve(null);
    }
  });
}

// Save favicon to cache
export async function cacheFavicon(domain: string, dataUrl: string) {
  faviconCache.set(domain, { dataUrl, timestamp: Date.now() });

  if (!faviconCacheDB) return;

  try {
    const transaction = faviconCacheDB.transaction([FAVICON_CACHE_STORE_NAME], 'readwrite');
    const store = transaction.objectStore(FAVICON_CACHE_STORE_NAME);
    store.put({ domain, dataUrl, timestamp: Date.now() });
  } catch (e) {
    // Silently fail - caching is non-critical
  }
}

// Fetch and cache favicon
export async function fetchAndCacheFavicon(url: string) {
  let domain: string;
  try {
    domain = new URL(url).hostname;
  } catch {
    return DEFAULT_FAVICON;
  }
  if (pendingFavicons.has(domain)) return pendingFavicons.get(domain)!;

  const faviconUrl = `https://a.favicon.im/${encodeURIComponent(domain)}?larger=true&throw-error-on-404=true`;
  const pending = (async () => {
    const cached = await getCachedFavicon(domain);
    if (cached) return cached;
    const response = await fetch(faviconUrl, { referrerPolicy: 'no-referrer' });
    if (response.status === 404) {
      await cacheFavicon(domain, DEFAULT_FAVICON);
      return DEFAULT_FAVICON;
    }
    if (!response.ok) return DEFAULT_FAVICON;
    const blob = await response.blob();
    if (!blob.type.startsWith('image/') || blob.size === 0) return DEFAULT_FAVICON;
    return new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : DEFAULT_FAVICON;
        if (typeof reader.result === 'string') void cacheFavicon(domain, result);
        resolve(result);
      };
      reader.onerror = () => resolve(DEFAULT_FAVICON);
      reader.readAsDataURL(blob);
    });
  })().catch(() => DEFAULT_FAVICON);
  pendingFavicons.set(domain, pending);
  try {
    const resolvedUrl = await pending;
    // The fragment identifies the domain without requesting a different SVG file.
    const placeholder = `${DEFAULT_FAVICON}#${encodeURIComponent(domain)}`;
    const selectorValue = CSS.escape(placeholder);
    // Retain the domain marker on a temporary fallback. A later successful request
    // can replace this same row even if its keyed render record has not changed.
    const visibleSource = resolvedUrl === DEFAULT_FAVICON ? placeholder : resolvedUrl;
    for (const img of document.querySelectorAll<HTMLImageElement>(`img[src="${selectorValue}"]`)) {
      img.src = visibleSource;
    }
    for (const icon of document.querySelectorAll<HTMLElement>(`[data-favicon-placeholder="${selectorValue}"]`)) {
      icon.outerHTML = renderFaviconSource(visibleSource, icon.dataset.faviconFallback);
    }
    return resolvedUrl;
  } finally {
    pendingFavicons.delete(domain);
  }
}

function renderFaviconSource(source: string, fallback = 'bookmark') {
  if (source === DEFAULT_FAVICON || source.startsWith(`${DEFAULT_FAVICON}#`)) {
    if (fallback === 'globe') {
      return `<span data-favicon-placeholder="${escapeHtml(source)}" data-favicon-fallback="globe">${globeIconSvgHtml}</span>`;
    }
    return `<span data-favicon-placeholder="${escapeHtml(source)}">${getIconSvg('bookmark', { className: 'bookmark-placeholder', width: 24, height: 24 })}</span>`;
  }
  return `<img src="${escapeHtml(source)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
}

// Inline system icons and placeholders inherit the active theme without re-rendering.
export function getFaviconHtml(url: string, fallback = 'bookmark') {
  if (url.startsWith('chrome://')) return getChromePageIconSvg(url);
  return renderFaviconSource(getFaviconUrl(url), fallback);
}

// Get favicon URL (sync, will cache async)
export function getFaviconUrl(url: string) {
  try {
    if (url.startsWith('chrome://')) {
      return getChromePageIcon(url);
    }
    const domain = new URL(url).hostname;

    const memoryEntry = faviconCache.get(domain);
    if (memoryEntry && Date.now() - memoryEntry.timestamp < FAVICON_CACHE_DURATION) return memoryEntry.dataUrl;
    faviconCache.delete(domain);

    fetchAndCacheFavicon(url).catch(() => {});
    return `${DEFAULT_FAVICON}#${encodeURIComponent(domain)}`;
  } catch {
    return DEFAULT_FAVICON;
  }
}

