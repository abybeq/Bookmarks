import { beforeEach, describe, expect, it, vi } from 'vitest';
import { highlightRanges, rankBookmarkEntries, searchBrowserHistory } from '../src/modules/search';
import type { BookmarkSearchEntry } from '../src/types/data';

const data = vi.hoisted(() => ({ entries: [] as BookmarkSearchEntry[] }));
vi.mock('../src/components/SearchSection.svelte', () => ({ default: {} }));
vi.mock('../src/components/model.svelte', () => ({ createSearchModel: () => ({ rows: [] }) }));
vi.mock('../src/modules/utils', () => ({}));
vi.mock('../src/modules/storage', () => ({ getCachedBookmarkSearchEntries: () => data.entries }));

function entry(id: string, title: string, url = ''): BookmarkSearchEntry {
  return { item: { id, title, url: url || undefined }, title: title.toLowerCase(), url: url.toLowerCase(), parentTitle: '', links: 0, folders: 0 };
}

beforeEach(() => { data.entries = []; });

describe('bookmark search ranking and safe highlighting', () => {
  it('matches every word and prioritizes an exact title over title-prefix and URL matches', () => {
    const entries = [entry('url', 'Other', 'https://example.test/design-system'), entry('prefix', 'Design system documentation'), entry('exact', 'Design system'), entry('partial', 'Design')];
    expect(rankBookmarkEntries(entries, 'design system').map(result => result.item.id)).toEqual(['exact', 'prefix', 'url']);
  });
  it('keeps original order for ties and ignores repeated query words', () => {
    expect(rankBookmarkEntries([entry('a', 'Work'), entry('b', 'Work')], 'work work').map(result => result.item.id)).toEqual(['a','b']);
  });
  it('merges overlapping highlight ranges and ignores empty terms without looping', () => {
    expect(highlightRanges('Book bookmarks', ['book', 'bookmark', ''])).toEqual([[0,4],[5,13]]);
    expect(highlightRanges('Nothing', ['missing'])).toEqual([]);
  });
});

describe('asynchronous browser history', () => {
  it('expands a page dominated by saved URLs until unsaved results are available', async () => {
    data.entries = [entry('saved', 'Saved', 'https://saved.test/')];
    const search = vi.fn().mockResolvedValueOnce([
      {url:'https://saved.test/', title:'Saved'}, {url:'https://fresh.test/', title:'Fresh'}
    ]).mockResolvedValueOnce([
      {url:'https://saved.test/', title:'Saved'}, {url:'https://fresh.test/', title:'Fresh'},
      {url:'https://second.test/', title:'Second'}
    ]);
    vi.stubGlobal('chrome', { history: { search } });
    const results = await searchBrowserHistory('fr', 1);
    expect(results.map(item => item.url)).toEqual(['https://fresh.test/','https://second.test/']);
    expect(search.mock.calls.map(([query]) => query.maxResults)).toEqual([2,4]);
  });
  it('discards a response that became stale while waiting for browser history', async () => {
    let valid = true;
    let resolve!: (value: chrome.history.HistoryItem[]) => void;
    vi.stubGlobal('chrome', {history:{search: vi.fn(() => new Promise(done => {resolve = done;}))}});
    const result = searchBrowserHistory('query', 8, () => valid);
    valid = false;
    resolve([{id:'1', url:'https://example.test/', title:'Example'}]);
    expect(await result).toEqual([]);
  });
  it('avoids browser history requests for one-character queries', async () => {
    const search = vi.fn();
    vi.stubGlobal('chrome', {history:{search}});
    expect(await searchBrowserHistory('a')).toEqual([]);
    expect(search).not.toHaveBeenCalled();
  });
});
