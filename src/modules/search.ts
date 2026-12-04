import type { SearchRowData } from '../components/model';
import { cloneMarkup } from './markup';
interface SearchEntry { item: chrome.bookmarks.BookmarkTreeNode; title: string; url: string; parentTitle: string; folders: number; links: number }
interface HistoryResult { url: string; title: string; lastVisitTime?: number }
interface SearchMatches { folders: SearchEntry[]; links: SearchEntry[]; chromePages: {title: string; url: string}[] }
type FocusItem = (index: number) => void;
type RenderCallback = () => void | Promise<void>;
interface SearchElement extends HTMLElement { searchRow?: SearchRowData & { iconKey: string; highlightKey: string; metaText: string; urlText: string } }
interface SectionState { element: HTMLElement; heading: HTMLElement; rows: Map<string, HTMLElement> }
// Search the prepared bookmark index immediately; history never blocks typing.
import {
  isSearchMode, setIsSearchMode, searchQuery, setSearchQuery, setOriginalSearchQuery,
  currentSearchId, setCurrentSearchId, setFocusedItemIndex, clearSelectionState
} from './state';
import {
  escapeHtml, isUrl, normalizeUrl, getBookmarkDisplayUrl, searchChromePages, formatVisitTime,
  searchIconSvgHtml, globeIconSvgHtml, linkIconSvgHtml, historyIconSvgHtml,
  getFolderIconSvg, getIconSvg, prepareFolderIcons, needsFolderIconPreparation
} from './utils';
import {
  getFaviconHtml, getCachedBookmarkSearchEntries, loadBookmarkSearchEntries,
  getFolderIconName, getFaviconUrl
} from './storage';

const MIN_HISTORY_QUERY_LENGTH = 2;
const INITIAL_HISTORY_LIMIT = 8;
const HISTORY_PAGE_SIZE = 20;
let historyLimit = INITIAL_HISTORY_LIMIT;
let historyLimitQuery = '';
let loadingHistoryId: number | null = null;
const CHATGPT_FAVICON_URL = 'icons/chatgpt.webp';
let searchBar: HTMLElement;
let searchInput: HTMLInputElement;
let searchIconContainer: HTMLElement;
let searchResultType: HTMLElement;
let itemsGrid: HTMLElement;
let searchResultsCount: HTMLElement;
let lastFocusItem: FocusItem | undefined;
let displayedHistory: HistoryResult[] = [];
let displayedHistoryQuery = '';
const sections = new Map<string, SectionState>();
let folderView: { className: string; content: DocumentFragment } | null = null;
let searchFocusWasNavigated = false;
let activeSearchTerms: string[] = [];

function searchTerms(query: string) {
  return [...new Set(query.toLowerCase().trim().split(/\s+/u).filter(Boolean))];
}

function matchScore(entry: SearchEntry, terms: string[], phrase: string) {
  const { title, url } = entry;
  let score = 0;
  for (const term of terms) {
    const titleIndex = title.indexOf(term);
    const urlIndex = url.indexOf(term);
    if (titleIndex < 0 && urlIndex < 0) return -1;
    if (titleIndex === 0) score += 100;
    else if (titleIndex > 0 && /[^\p{L}\p{N}]/u.test(title[titleIndex - 1])) score += 75;
    else if (titleIndex > 0) score += 50;
    else score += 10;
  }
  const titleWords = title.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (title === phrase || (titleWords.length === terms.length && terms.every(term => titleWords.includes(term)))) score += 300;
  else if (title.startsWith(phrase)) score += 200;
  else if (title.includes(phrase)) score += 100;
  return score;
}

export function rankBookmarkEntries(entries: SearchEntry[], query: string) {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const phrase = terms.join(' ');
  return entries.map((entry, index) => ({ entry, index, score: matchScore(entry, terms, phrase) }))
    .filter(result => result.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(result => result.entry);
}

export function highlightRanges(value: string, terms: string[]) {
  const lower = value.toLowerCase();
  const ranges: [number, number][] = [];
  for (const term of terms) {
    if (!term) continue;
    let index = lower.indexOf(term);
    while (index >= 0) {
      ranges.push([index, index + term.length]);
      index = lower.indexOf(term, index + term.length);
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return ranges.reduce((merged, range) => {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
    return merged;
  }, [] as [number, number][]);
}

// Speed: remembers the text and highlight each element shows now. A field whose
// highlight is unchanged by a keystroke (for example a URL that never matched)
// keeps its existing text nodes instead of being rebuilt.
const renderedHighlights = new WeakMap<Element, string>();

function setHighlightedText(element: Element | null, value: string, terms: string[]) {
  if (!element) return;
  const ranges = highlightRanges(value, terms);
  const renderedKey = `${value}\0${ranges.join(';')}`;
  if (renderedHighlights.get(element) === renderedKey) return;
  renderedHighlights.set(element, renderedKey);
  if (!ranges.length) {
    element.textContent = value;
    return;
  }
  const nodes = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) nodes.push(document.createTextNode(value.slice(cursor, start)));
    const mark = document.createElement('mark');
    mark.className = 'search-match';
    mark.textContent = value.slice(start, end);
    nodes.push(mark);
    cursor = end;
  }
  if (cursor < value.length) nodes.push(document.createTextNode(value.slice(cursor)));
  element.replaceChildren(...nodes);
}

export function markSearchFocusNavigated() {
  searchFocusWasNavigated = true;
}

export function initSearchElements() {
  searchBar = document.getElementById('search-bar') as HTMLElement;
  searchInput = document.getElementById('search-input') as HTMLInputElement;
  searchIconContainer = document.getElementById('search-icon-container') as HTMLElement;
  searchResultType = document.getElementById('search-result-type') as HTMLElement;
  itemsGrid = document.getElementById('items-grid') as HTMLElement;
  searchResultsCount = document.getElementById('search-results-count') as HTMLElement;

  // Warm the same snapshot used by folder rendering, and refresh on mutations.
  const refresh = async () => {
    await loadBookmarkSearchEntries();
    if (isSearchMode && getCachedBookmarkSearchEntries()) renderSearchResults(lastFocusItem, true);
  };
  void refresh();
  for (const event of ['onCreated', 'onRemoved', 'onChanged', 'onMoved',
    'onChildrenReordered', 'onImportEnded'] as const) {
    chrome.bookmarks[event].addListener(() => {
      // Folder rendering warms the index when needed. Do not rebuild it for
      // every imported or moved bookmark while search is closed.
      if (isSearchMode) void refresh();
    });
  }
}

export function setSearchIcon(type: string, faviconUrl: string | null = null) {
  if (!searchIconContainer) return;
  const html = type === 'website' && faviconUrl ? getFaviconHtml(faviconUrl, 'globe')
    : type === 'bookmark' && faviconUrl ? getFaviconHtml(faviconUrl)
    : type === 'globe' ? globeIconSvgHtml
    : type === 'folder' ? getFolderIconSvg()
    : type === 'link' ? linkIconSvgHtml
    : type === 'history' ? historyIconSvgHtml
    : type === 'favicon' && faviconUrl
      ? `<img src="${escapeHtml(faviconUrl)}" alt="" class="search-favicon" style="width: 24px; height: 24px; object-fit: contain;">`
      : searchIconSvgHtml;
  // Keep an already loaded icon in place across keystrokes.
  if (searchIconContainer.dataset.iconKey === html) return;
  searchIconContainer.dataset.iconKey = html;
  searchIconContainer.innerHTML = html;
}

export function setSearchResultType(type = '') {
  if (!searchResultType) return;
  const labels: Record<string, string> = {
    folder: 'Folder',
    link: 'Bookmark',
    'browser-history': 'History',
    'history-more': 'History',
    'chrome-page': 'Chrome page',
    suggestion: 'Search',
    chatgpt: 'ChatGPT',
    url: 'Website'
  };
  const label = labels[type] || '';
  searchResultType.textContent = label;
  searchResultType.hidden = !label;
}

export function showAskTarget(provider = 'search') {
  if (provider === 'chatgpt') setSearchIcon('favicon', CHATGPT_FAVICON_URL);
  else setSearchIcon('search');
  setSearchResultType(provider === 'chatgpt' ? 'chatgpt' : 'suggestion');
}

export function showSearchTarget() {
  showAskTarget('search');
}

export function enterSearchMode(initialChar = '', focusItem?: FocusItem) {
  clearSelectionState();
  document.querySelectorAll('.list-item.selected').forEach(el => {
    el.classList.remove('selected', 'selection-first', 'selection-middle', 'selection-last', 'selection-single');
  });
  setIsSearchMode(true);
  setSearchQuery(initialChar);
  setOriginalSearchQuery(initialChar);
  searchBar.classList.add('active');
  document.body.classList.add('search-active');
  searchInput.value = initialChar;
  searchInput.focus();
  searchInput.selectionStart = searchInput.selectionEnd = initialChar.length;
  showSearchTarget();
  renderSearchResults(focusItem);
}

export function exitSearchMode(renderItems?: RenderCallback, renderBreadcrumb?: RenderCallback, resetKeyboardFocus?: () => void) {
  // Invalidate every pending tree/history response, including exit and re-entry.
  setCurrentSearchId(currentSearchId + 1);
  setIsSearchMode(false);
  setSearchQuery('');
  setOriginalSearchQuery('');
  // A collapsed text input can still own keyboard focus. Return typing to the
  // page controller so the next character starts a fresh search session.
  searchInput.blur();
  searchBar.classList.remove('active');
  document.body.classList.remove('search-active');
  searchInput.value = '';
  sections.clear();
  if (folderView) {
    itemsGrid.className = folderView.className;
    itemsGrid.replaceChildren(folderView.content);
    folderView = null;
  }
  displayedHistory = [];
  displayedHistoryQuery = '';
  activeSearchTerms = [];
  historyLimit = INITIAL_HISTORY_LIMIT;
  historyLimitQuery = '';
  setSearchIcon('search');
  setSearchResultType();
  resetKeyboardFocus?.();
  renderItems?.();
  renderBreadcrumb?.();
}

export function searchAllItems(query: string): SearchMatches {
  const normalizedQuery = query.toLowerCase().trim();
  const folders: SearchEntry[] = [];
  const links: SearchEntry[] = [];
  if (!normalizedQuery) return { folders, links, chromePages: [] };
  for (const entry of rankBookmarkEntries(getCachedBookmarkSearchEntries() || [], normalizedQuery)) {
    (entry.item.url ? links : folders).push(entry);
  }
  return { folders, links, chromePages: searchChromePages(normalizedQuery) };
}

export async function searchBrowserHistory(query: string, limit = INITIAL_HISTORY_LIMIT, isCurrent = () => true): Promise<HistoryResult[]> {
  if (query.length < MIN_HISTORY_QUERY_LENGTH || !chrome.history) return [];
  try {
    // Fetch one extra unsaved URL to determine whether Show more is needed.
    let maxResults = limit + 1;
    while (isCurrent()) {
      const results = await chrome.history.search({ text: query, maxResults, startTime: 0 });
      if (!isCurrent()) return [];
      const history = unsavedHistory(results.filter((item): item is chrome.history.HistoryItem & {url: string} => !!item.url).map(item => ({
        ...item, title: item.title || item.url
      })));
      if (history.length > limit || results.length < maxResults) return history;
      maxResults *= 2;
    }
  } catch (error) {
    console.error('Error searching browser history:', error);
  }
  return [];
}

function historyRows(history: HistoryResult[]) {
  const rows = history.slice(0, historyLimit).map(item => row(
    `history:${item.url}`, 'browser-history', item.title, item.url, formatVisitTime(item.lastVisitTime || 0)
  ));
  if (history.length > historyLimit) rows.push(row('history-more', 'history-more', 'Show more'));
  return rows;
}

export async function showMoreHistory(focusNewResults = false) {
  if (!isSearchMode || loadingHistoryId === currentSearchId ||
      unsavedHistory(displayedHistory).length <= historyLimit) return;
  const requestId = currentSearchId + 1;
  setCurrentSearchId(requestId);
  loadingHistoryId = requestId;
  const isCurrent = () => isSearchMode && currentSearchId === requestId;
  const previousLimit = historyLimit;
  const nextLimit = historyLimit + HISTORY_PAGE_SIZE;
  const results = await searchBrowserHistory(searchQuery.trim(), nextLimit, isCurrent);
  if (loadingHistoryId === requestId) loadingHistoryId = null;
  if (!isCurrent() || !results.length) return;
  const shouldMoveFocus = focusNewResults &&
    itemsGrid.querySelector<HTMLElement>('.keyboard-focused')?.dataset.type === 'history-more';
  historyLimit = nextLimit;
  displayedHistory = results;
  displayedHistoryQuery = searchQuery.trim().toLowerCase();
  renderHistory(searchAllItems(searchQuery), results, lastFocusItem);
  if (shouldMoveFocus && results[previousLimit]) {
    const key = `history:${results[previousLimit].url}`;
    const index = getNavigableItems().findIndex(item => item.dataset.searchKey === key);
    if (index >= 0) lastFocusItem?.(index);
  }
}

let savedUrlEntries: SearchEntry[] | null = null;
let savedUrls = new Set();
function unsavedHistory(history: HistoryResult[]) {
  const entries = getCachedBookmarkSearchEntries();
  if (entries !== savedUrlEntries) {
    savedUrlEntries = entries;
    savedUrls = new Set((entries || []).filter(entry => entry.url).map(entry => entry.url));
  }
  return history.filter(item => !savedUrls.has(item.url.toLowerCase()));
}

function row(key: string, type: string, title: string, url = '', meta = '', itemId = '', parentTitle = ''): SearchRowData {
  return { key, type, title, url, meta, itemId, parentTitle };
}

function updateRow(element: HTMLElement, data: SearchRowData) {
  const previous = (element as SearchElement).searchRow;
  const highlightKey = activeSearchTerms.join('\0');
  // Speed: each keystroke updates every matching row. Only the query terms
  // usually change, so the work below is skipped for parts that stay the same.
  const highlightChanged = !previous || previous.highlightKey !== highlightKey;
  const urlChanged = !previous || previous.url !== data.url;
  const shouldHighlight = ['folder', 'link', 'browser-history', 'chrome-page'].includes(data.type);
  const terms = shouldHighlight ? activeSearchTerms : [];
  // Shortened URLs need a full URL parse. Reuse the previous result while the
  // row's address is unchanged (a row keeps its type; see updateSection).
  const metaText = data.type !== 'link' ? data.meta
    : previous && previous.meta === data.meta ? previous.metaText : getBookmarkDisplayUrl(data.meta);
  const urlText = data.type !== 'link' && data.type !== 'browser-history' ? data.url
    : previous && !urlChanged ? previous.urlText : getBookmarkDisplayUrl(data.url);
  if (data.type === 'folder' && (!previous || previous.parentTitle !== data.parentTitle)) {
    const parent = element.querySelector('.list-item-url');
    if (parent) parent.textContent = data.parentTitle;
  }
  if (highlightChanged || previous.title !== data.title) {
    setHighlightedText(element.querySelector('.list-item-title'), data.title, terms);
  }
  if (highlightChanged || previous.meta !== data.meta) {
    const meta = element.querySelector('.list-item-meta') || element.querySelector('.list-item-url');
    if (meta) setHighlightedText(meta, metaText, ['link', 'chrome-page'].includes(data.type) ? terms : []);
  }
  if (urlChanged) {
    if (element.tagName === 'A') element.setAttribute('href', data.url);
    if (data.type === 'url') element.dataset.url = data.url;
  }
  if (data.type === 'browser-history' && (highlightChanged || urlChanged)) {
    setHighlightedText(element.querySelector('.list-item-url'), urlText, terms);
  }
  if (highlightChanged || urlChanged) {
    element.classList.toggle('search-url-match', ['link', 'browser-history', 'chrome-page'].includes(data.type) &&
      highlightRanges(urlText, terms).length > 0);
  }
  if (data.type === 'suggestion' || data.type === 'chatgpt') {
    element.dataset.suggestion = data.title;
    element.dataset.provider = data.type === 'chatgpt' ? 'chatgpt' : 'search';
  }
  const iconKey = data.type === 'chatgpt' ? CHATGPT_FAVICON_URL : data.type === 'history-more' ? 'history-more' : data.type === 'folder' ? getFolderIconName(data.itemId)
    : data.type === 'suggestion' ? 'search' : data.url;
  if (!previous || previous.iconKey !== iconKey) {
    const icon = element.querySelector('.list-item-icon');
    if (icon) icon.replaceChildren(cloneMarkup(data.type === 'chatgpt' ? `<img src="${CHATGPT_FAVICON_URL}" alt="">` : data.type === 'history-more' ? getIconSvg('chevron-down', { fill: 'var(--text-secondary)' }) : data.type === 'folder'
      ? getFolderIconSvg(iconKey)
      : data.type === 'suggestion' ? searchIconSvgHtml
        : getFaviconHtml(data.url, data.type === 'url' ? 'globe' : 'bookmark')));
  }
  (element as SearchElement).searchRow = { ...data, iconKey, highlightKey, metaText, urlText };
}

function createRow(data: SearchRowData): HTMLElement {
  const isLink = ['link', 'browser-history', 'chrome-page'].includes(data.type);
  const element = document.createElement(data.type === 'history-more' ? 'button' : isLink ? 'a' : 'div');
  element.className = `list-item${['url', 'suggestion', 'browser-history', 'chrome-page'].includes(data.type) ? ` ${data.type}-item` : ''}`;
  if (data.type === 'chatgpt') element.classList.add('suggestion-item');
  if (element instanceof HTMLButtonElement) {
    element.type = 'button';
    element.classList.add('history-more-item');
  }
  element.dataset.type = data.type;
  element.dataset.searchKey = data.key;
  if (data.itemId) element.dataset.itemId = data.itemId;
  // Only this fixed structure is parsed. User strings are assigned by updateRow
  // through text nodes, attributes and safely generated icon markup.
  element.append(cloneMarkup('<div class="list-item-icon"></div><span class="list-item-title"></span>'));
  if (['folder', 'link', 'browser-history', 'chrome-page', 'suggestion', 'chatgpt'].includes(data.type)) {
    const meta = document.createElement('span');
    meta.className = ['link', 'chrome-page'].includes(data.type) ? 'list-item-url' : 'list-item-meta';
    element.append(meta);
  }
  if (data.type === 'browser-history' || data.type === 'folder') {
    const url = document.createElement('span');
    url.className = 'list-item-url';
    element.querySelector('.list-item-title')!.after(url);
  }
  updateRow(element, data);
  return element;
}

// One keyed owner creates or updates each row exactly once. Existing nodes keep
// loaded favicons, selection and keyboard classes while ranking changes order.
function updateSection(key: string, title: string, rows: SearchRowData[]) {
  let section = sections.get(key);
  if (!section) {
    const element = document.createElement('div');
    element.className = `list-section ${key}-section`;
    const heading = document.createElement('div');
    heading.className = 'search-section-title';
    heading.textContent = title;
    element.append(heading);
    section = { element, heading, rows: new Map() };
    sections.set(key, section);
  }
  const keys = new Set(rows.map(data => data.key));
  for (const [rowKey, element] of section.rows) {
    if (!keys.has(rowKey)) {
      element.remove();
      section.rows.delete(rowKey);
    }
  }
  let cursor = section.heading.nextSibling;
  for (const data of rows) {
    let element = section.rows.get(data.key);
    if (element && element.dataset.type !== data.type) {
      if (cursor === element) cursor = element.nextSibling;
      element.remove();
      section.rows.delete(data.key);
      element = undefined;
    }
    if (!element) {
      element = createRow(data);
      section.rows.set(data.key, element);
    } else updateRow(element, data);
    if (element !== cursor) section.element.insertBefore(element, cursor);
    cursor = element.nextSibling;
  }
  return section.element;
}

function renderResults(query: string, matches: SearchMatches, history: HistoryResult[], focusItem: FocusItem | undefined, preserveFocus: boolean) {
  const focused = itemsGrid.querySelector<HTMLElement>('.keyboard-focused');
  const focusedKey = preserveFocus && searchFocusWasNavigated ? focused?.dataset.searchKey : null;
  const { folders, links, chromePages } = matches;
  const queryIsUrl = isUrl(query);
  const hasBookmarks = folders.length + links.length + chromePages.length > 0;
  const groups: [string, string, SearchRowData[]][] = [];
  if (queryIsUrl && hasBookmarks) {
    groups.push(['url', 'Open', [row('url', 'url', query, normalizeUrl(query))]]);
  }
  groups.push(['folders', 'Folders', folders.map(entry => row(
    `folder:${entry.item.id}`, 'folder', entry.item.title, '',
    entry.folders > 0 ? `${entry.folders} ⋅ ${entry.links}` : `${entry.links}`, entry.item.id, entry.parentTitle
  ))]);
  groups.push(['bookmarks', 'Bookmarks', links.map(({ item }) => row(
    `link:${item.id}`, 'link', item.title, item.url || '', item.url || '', item.id
  ))]);
  groups.push(['browser-history', 'History', historyRows(history)]);
  if (query && (!queryIsUrl || !hasBookmarks)) {
    groups.push(queryIsUrl
      ? ['url', 'Open', [row('url', 'url', query, normalizeUrl(query))]]
      : ['suggestions', 'Ask', [
        row('query', 'suggestion', query, '', 'Search'),
        row('chatgpt', 'chatgpt', query, '', 'ChatGPT')
      ]]);
  }
  groups.push(['chrome-pages', 'Chrome pages', chromePages.map(page => row(
    `chrome:${page.url}`, 'chrome-page', page.title, page.url, page.url
  ))]);

  // Keep the rendered folder view detached while searching so cancelling can
  // restore it in the same frame, including already loaded favicons.
  if (!sections.size) {
    const content = document.createDocumentFragment();
    content.append(...itemsGrid.childNodes);
    folderView = { className: itemsGrid.className, content };
  }
  itemsGrid.className = 'list-view';
  const visibleGroups = groups.filter(([, , rows]) => rows.length);
  const keys = new Set(visibleGroups.map(([key]) => key));
  for (const [key, section] of sections) {
    if (!keys.has(key)) {
      section.element.remove();
      sections.delete(key);
    }
  }
  let cursor = itemsGrid.firstChild;
  for (const [key, title, rows] of visibleGroups) {
    const element = updateSection(key, title, rows);
    if (element !== cursor) itemsGrid.insertBefore(element, cursor);
    cursor = element.nextSibling;
  }
  renderSearchCount(folders.length + links.length + chromePages.length + Math.min(history.length, historyLimit));
  const items = getNavigableItems();
  const index = focusedKey ? items.findIndex(item => item.dataset.searchKey === focusedKey) : -1;
  if (index >= 0) {
    // History can shift indexes without changing the selected result.
    setFocusedItemIndex(index);
  } else if (!preserveFocus || !searchFocusWasNavigated || focusedKey) {
    if (items.length && focusItem) focusItem(0);
    else setFocusedItemIndex(-1);
  }
  if (!items.length) {
    showSearchTarget();
  }
}

function renderSearchCount(count: number) {
  searchResultsCount.textContent = `${count} result${count === 1 ? '' : 's'}`;
}

function renderHistory(matches: SearchMatches, history: HistoryResult[], focusItem: FocusItem | undefined) {
  const focused = itemsGrid.querySelector<HTMLElement>('.keyboard-focused');
  if (history.length) {
    const element = updateSection('browser-history', 'History', historyRows(history));
    if (element.parentNode !== itemsGrid) {
      const before = sections.get('suggestions')?.element || sections.get('chrome-pages')?.element || null;
      itemsGrid.insertBefore(element, before);
    }
  } else {
    const section = sections.get('browser-history');
    if (section) section.element.remove();
    sections.delete('browser-history');
  }
  renderSearchCount(matches.folders.length + matches.links.length + matches.chromePages.length + Math.min(history.length, historyLimit));
  if (!searchFocusWasNavigated && getNavigableItems().length && focusItem) {
    focusItem(0);
  } else if (focused) {
    const index = getNavigableItems().indexOf(focused);
    if (index >= 0) setFocusedItemIndex(index);
    else if (getNavigableItems().length && focusItem) focusItem(0);
    else setFocusedItemIndex(-1);
  }
}

export async function deleteHistoryUrl(url: string) {
  await chrome.history.deleteUrl({ url });
  displayedHistory = displayedHistory.filter(item => item.url !== url);
  renderSearchResults(lastFocusItem, true);
}

export function renderSearchResults(focusItem?: FocusItem, preserveFocus = false) {
  if (!isSearchMode) return;
  if (!preserveFocus) searchFocusWasNavigated = false;
  lastFocusItem = focusItem;
  const thisSearchId = currentSearchId + 1;
  setCurrentSearchId(thisSearchId);
  const query = searchQuery.trim();
  activeSearchTerms = searchTerms(query);
  const normalizedQuery = query.toLowerCase();
  if (historyLimitQuery !== normalizedQuery) {
    historyLimitQuery = normalizedQuery;
    historyLimit = INITIAL_HISTORY_LIMIT;
  }
  const isCurrent = () => isSearchMode && thisSearchId === currentSearchId;
  const matches = searchAllItems(query);
  // Keep matching history visible while a more specific query is in flight.
  const history = query.length >= MIN_HISTORY_QUERY_LENGTH &&
    displayedHistoryQuery && normalizedQuery.startsWith(displayedHistoryQuery)
    ? unsavedHistory(displayedHistory.filter(item =>
      item.title.toLowerCase().includes(normalizedQuery) || item.url.toLowerCase().includes(normalizedQuery)))
    : [];
  const commitResults = () => {
    if (!isCurrent()) return;
    renderResults(query, matches, history, focusItem, preserveFocus);

    if (!getCachedBookmarkSearchEntries()) {
      void loadBookmarkSearchEntries().then(() => {
        if (isCurrent() && getCachedBookmarkSearchEntries()) renderSearchResults(focusItem, true);
      });
    }
    if (query.length < MIN_HISTORY_QUERY_LENGTH) return;
    void searchBrowserHistory(query, historyLimit, isCurrent).then(results => {
      if (!isCurrent()) return;
      displayedHistory = results;
      displayedHistoryQuery = normalizedQuery;
      renderHistory(matches, unsavedHistory(results), focusItem);
    });
  };
  const icons = matches.folders.map(entry => getFolderIconName(entry.item.id));
  if (needsFolderIconPreparation(icons)) {
    // A folder found outside the current view may have an unseen saved custom icon.
    // Await only those local definitions; stale queries never commit after this pause.
    void prepareFolderIcons(icons).then(commitResults);
  } else {
    // Default/cached icons keep the common per-keystroke path fully synchronous.
    commitResults();
  }

}

export function handleSearchInput(e: Event, focusItem: FocusItem | undefined, resetKeyboardFocus: (() => void) | undefined, exitSearchModeCallback: () => void) {
  if (!(e.target instanceof HTMLInputElement)) return;
  setSearchQuery(e.target.value);
  setOriginalSearchQuery(searchQuery);
  if (!searchQuery) {
    exitSearchModeCallback();
    return;
  }
  renderSearchResults(focusItem);
  if (!getNavigableItems().length) resetKeyboardFocus?.();
}

export function getNavigableItems() {
  return itemsGrid ? Array.from(itemsGrid.querySelectorAll<HTMLElement>('.list-item')) : [];
}
