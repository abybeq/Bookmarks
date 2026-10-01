import { beforeEach, describe, expect, it, vi } from 'vitest';
import { currentFolderId, navigationStack, setCurrentFolderId, setNavigationStack, ROOT_FOLDER_ID } from '../src/modules/state';
import { getNavigationStackForFolder, initializeHistoryState, navigateToFolder, restoreNavigationToFolder, handlePopState } from '../src/modules/navigation';

const fixture = vi.hoisted(() => ({
  folders: new Map<string, chrome.bookmarks.BookmarkTreeNode>(),
  lookup: vi.fn<(id: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>>()
}));
vi.mock('../src/modules/storage', () => ({
  getBookmarkById: fixture.lookup,
  getBookmarks: async () => [], getTotalBookmarkCount: async () => 0,
  updateBookmark: vi.fn(), saveEditForUndo: vi.fn()
}));
vi.mock('../src/modules/utils', () => ({ escapeHtml: (value: string) => value, showNotification: vi.fn() }));

beforeEach(() => {
  fixture.folders.clear();
  fixture.lookup.mockReset();
  fixture.lookup.mockImplementation(async id => fixture.folders.get(id) || null);
  setCurrentFolderId(ROOT_FOLDER_ID);
  setNavigationStack([]);
  vi.stubGlobal('document', { querySelectorAll: () => [], getElementById: () => null });
  vi.stubGlobal('window', { location: { hash: '', pathname: '/newtab.html' } });
  vi.stubGlobal('history', { pushState: vi.fn(), replaceState: vi.fn() });
});

function nestedFolders() {
  fixture.folders.set('a', {id: 'a', parentId: ROOT_FOLDER_ID, title: 'A'});
  fixture.folders.set('b', {id: 'b', parentId: 'a', title: 'B'});
}

describe('folder navigation restoration', () => {
  it('repairs a browser history entry whose saved folder was removed', async () => {
    window.location.hash = '#folder/removed';
    await handlePopState({state:{folderId:'removed',navigationStack:['a','removed']}} as PopStateEvent, vi.fn(), vi.fn());
    expect(currentFolderId).toBe(ROOT_FOLDER_ID);
    expect(navigationStack).toEqual([]);
    expect(history.replaceState).toHaveBeenCalledWith({folderId:ROOT_FOLDER_ID,navigationStack:[]}, '', '/newtab.html');
  });
  it('stores the resolved canonical path in history after initial asynchronous hash restoration', async () => {
    nestedFolders();
    window.location.hash = '#folder/b';
    await initializeHistoryState(vi.fn(), vi.fn());
    expect(currentFolderId).toBe('b');
    expect(navigationStack).toEqual(['a', 'b']);
    expect(history.replaceState).toHaveBeenCalledWith({folderId:'b', navigationStack:['a','b']}, '', '#folder/b');
  });

  it('rejects missing folders, links, and parent cycles', async () => {
    fixture.folders.set('link', {id:'link', parentId:ROOT_FOLDER_ID, title:'Link', url:'https://example.test'});
    fixture.folders.set('a', {id:'a', parentId:'b', title:'A'});
    fixture.folders.set('b', {id:'b', parentId:'a', title:'B'});
    expect(await getNavigationStackForFolder('missing')).toBeNull();
    expect(await getNavigationStackForFolder('link')).toBeNull();
    expect(await getNavigationStackForFolder('a')).toBeNull();
  });

  it('uses the root and a canonical URL when the initial hash no longer exists', async () => {
    window.location.hash = '#folder/missing';
    await initializeHistoryState(vi.fn(), vi.fn());
    expect(currentFolderId).toBe(ROOT_FOLDER_ID);
    expect(history.replaceState).toHaveBeenCalledWith({folderId:ROOT_FOLDER_ID, navigationStack:[]}, '', '/newtab.html');
  });

  it('ignores a slow restored path when the user navigates elsewhere', async () => {
    let resolve!: (folder: chrome.bookmarks.BookmarkTreeNode) => void;
    fixture.lookup.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const slow = restoreNavigationToFolder('a', vi.fn(), vi.fn());
    await navigateToFolder(ROOT_FOLDER_ID);
    resolve({id:'a', parentId:ROOT_FOLDER_ID, title:'A'});
    await slow;
    expect(currentFolderId).toBe(ROOT_FOLDER_ID);
    expect(navigationStack).toEqual([]);
  });
});
