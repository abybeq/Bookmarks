import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { KeyboardCallbacks } from '../src/modules/keyboard';

const mocks = vi.hoisted(() => ({
  rows: [] as HTMLElement[],
  copied: vi.fn(async () => true),
  navigate: vi.fn(),
  ask: vi.fn(),
  icon: vi.fn(),
  label: vi.fn(),
  showAsk: vi.fn(),
  bookmarks: new Map<string, chrome.bookmarks.BookmarkTreeNode>(),
}));

vi.mock('../src/modules/search', () => ({
  getNavigableItems: () => mocks.rows,
  setSearchIcon: mocks.icon,
  setSearchResultType: mocks.label,
  showAskTarget: mocks.showAsk,
  showMoreHistory: vi.fn(),
  markSearchFocusNavigated: vi.fn(),
}));
vi.mock('../src/modules/storage', () => ({
  getFaviconUrl: (url: string) => url,
  copyLinkToClipboard: mocks.copied,
  getBookmarkById: async (id: string) => mocks.bookmarks.get(id) ?? null,
}));
vi.mock('../src/modules/navigation', () => ({
  getFolderById: async (id: string) => mocks.bookmarks.get(id) ?? null,
}));
vi.mock('../src/modules/utils', () => ({
  isUrl: (value: string) => value.startsWith('https://'),
  navigateToUrl: mocks.navigate,
  openAskTarget: mocks.ask,
}));

import * as state from '../src/modules/state';
import * as keyboard from '../src/modules/keyboard';

let active: FakeElement | null;
let selected: string[];
let controls: Map<string, FakeElement>;
let keyHandler: ((event: KeyboardEvent) => Promise<void>) | undefined;

/** A minimal DOM boundary: focus/selection dispatch are exercised against real keyboard code. */
class FakeElement {
  id = '';
  classList = {
    values: new Set<string>(),
    add: (...values: string[]) => values.forEach(value => this.classList.values.add(value)),
    remove: (...values: string[]) => values.forEach(value => this.classList.values.delete(value)),
    contains: (value: string) => this.classList.values.has(value),
  };
  dataset: Record<string, string> = {};
  tagName = 'DIV';
  isContentEditable = false;
  value = '';
  selectionStart = 0;
  selectionEnd = 0;
  section: FakeElement | null = null;
  url: string | null = null;
  focus() { active = this; }
  blur() { if (active === this) active = null; }
  click = vi.fn();
  getBoundingClientRect() { return { top: 160, bottom: 200 }; }
  closest(selector: string) { return selector.includes('.list-section') ? this.section : null; }
  getAttribute(name: string) { return name === 'href' ? this.url : null; }
  contains(node: FakeElement | null) { return this === node || mocks.rows.includes(node as unknown as HTMLElement); }
  querySelectorAll() { return mocks.rows.filter(row => row.classList.contains('keyboard-focused')); }
}

function row(id: string, type = 'link', section: FakeElement | null = null) {
  const element = new FakeElement();
  element.dataset = { itemId: id, type };
  element.section = section;
  element.url = type === 'link' ? `https://${id}.test` : null;
  mocks.bookmarks.set(id, { id, title: id, parentId: '2', ...(element.url ? { url: element.url } : {}) });
  return element as unknown as HTMLElement;
}

async function key(value: string, options: Partial<KeyboardEvent> = {}) {
  const event = {
    key: value, code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
    preventDefault: vi.fn(), stopPropagation: vi.fn(), ...options,
  } as unknown as KeyboardEvent;
  await keyHandler?.(event);
  return event;
}

function configure(callbacks: Partial<KeyboardCallbacks> = {}) {
  keyboard.setKeyboardCallbacks({
    getSelectionSize: () => selected.length,
    getSelectedIds: () => [...selected],
    setItemSelection: ids => { selected = ids; },
    clearSelection: () => { selected = []; },
    ...callbacks,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.copied.mockResolvedValue(true);
  mocks.bookmarks.clear();
  mocks.rows = [];
  selected = [];
  active = new FakeElement();
  controls = new Map(['search-input', 'items-grid', 'delete-modal-overlay'].map(id => [id, new FakeElement()]));
  controls.get('search-input')!.tagName = 'INPUT';
  keyHandler = undefined;
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('Node', FakeElement);
  vi.stubGlobal('document', {
    get activeElement() { return active; },
    getElementById: (id: string) => controls.get(id) ?? null,
    addEventListener: (type: string, handler: (event: KeyboardEvent) => Promise<void>) => {
      if (type === 'keydown') keyHandler = handler;
    },
  });
  vi.stubGlobal('window', { innerHeight: 800, scrollBy: vi.fn(), scrollTo: vi.fn() });
  state.setCurrentFolderId('2');
  state.setIsSearchMode(false);
  state.setSearchQuery('');
  state.setOriginalSearchQuery('');
  configure();
  keyboard.initKeyboardElements();
  keyboard.resetKeyboardFocus();
  keyboard.initKeyboardShortcuts();
});

afterEach(() => vi.unstubAllGlobals());

describe('keyboard selection and navigation', () => {
  function addMore() {
    const more = new FakeElement();
    more.id = 'more-toggle';
    more.tagName = 'BUTTON';
    more.section = new FakeElement();
    controls.set('more-toggle', more);
    return more;
  }

  it('reaches More after the last row, clamps there, and returns to the list', async () => {
    mocks.rows = [row('a'), row('b')];
    const more = addMore();
    keyboard.focusItem(1);
    await key('ArrowDown');
    expect(active).toBe(more);
    expect(state.focusedItemIndex).toBe(2);
    expect(mocks.rows.some(item => item.classList.contains('keyboard-focused'))).toBe(false);
    await key('ArrowDown');
    expect(active).toBe(more);
    await key('ArrowUp');
    expect(state.focusedItemIndex).toBe(1);
    expect(more.classList.contains('keyboard-focused')).toBe(false);
    expect(active).not.toBe(more);
  });

  it('includes More as the last Cmd navigation group and returns to the prior group', async () => {
    const folders = new FakeElement(), links = new FakeElement();
    mocks.rows = [row('a', 'folder', folders), row('b', 'link', links), row('c', 'link', links)];
    const more = addMore();
    keyboard.focusItem(0);
    await key('ArrowDown', { metaKey: true });
    expect(state.focusedItemIndex).toBe(1);
    await key('ArrowDown', { metaKey: true });
    expect(active).toBe(more);
    await key('ArrowUp', { metaKey: true });
    expect(state.focusedItemIndex).toBe(1);
  });

  it('opens More with Enter, Space, or Right without activating a bookmark', async () => {
    mocks.rows = [row('a')];
    const more = addMore();
    keyboard.focusMoreButton();
    for (const value of ['Enter', ' ', 'ArrowRight']) await key(value);
    expect(more.click).toHaveBeenCalledTimes(3);
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('navigates More in an empty folder and Escape clears its focus at root', async () => {
    const more = addMore();
    await key('ArrowDown');
    expect(active).toBe(more);
    await key('Escape');
    expect(state.focusedItemIndex).toBe(-1);
    expect(active).not.toBe(more);
  });

  it('keeps More navigation stable when delayed results insert rows before it', async () => {
    state.setIsSearchMode(true);
    mocks.rows = [row('a')];
    const more = addMore();
    keyboard.focusMoreButton();
    mocks.rows.push(row('b'));
    await key('ArrowUp');
    expect(state.focusedItemIndex).toBe(1);
    expect(active).toBe(controls.get('search-input'));
    expect(more.classList.contains('keyboard-focused')).toBe(false);
  });

  it('blocks bookmark deletion and context actions while More owns focus', async () => {
    mocks.rows = [row('a')];
    addMore();
    const remove = vi.fn(), context = vi.fn();
    configure({ deleteItem: remove, showContextMenuFromKeyboard: context });
    keyboard.focusMoreButton();
    await key('Backspace');
    await key('Delete');
    await key('e', { metaKey: true });
    expect(remove).not.toHaveBeenCalled();
    expect(context).not.toHaveBeenCalled();
  });

  it('extends then shrinks a range without moving its anchor', async () => {
    mocks.rows = [row('a'), row('b'), row('c'), row('d')];
    keyboard.focusItem(1);
    await key('ArrowDown', { shiftKey: true });
    expect(selected).toEqual(['b', 'c']);
    await key('ArrowDown', { shiftKey: true });
    expect(selected).toEqual(['b', 'c', 'd']);
    await key('ArrowUp', { shiftKey: true });
    expect(selected).toEqual(['b', 'c']);
    expect(state.focusedItemIndex).toBe(2);
  });

  it('moves the selected group and restores focus by ID after rows reorder', async () => {
    mocks.rows = [row('a'), row('b'), row('c')];
    selected = ['b', 'c'];
    keyboard.focusItem(1);
    const move = vi.fn(async (_direction: number, _ids: string[], beforeAnimation?: () => void) => {
      mocks.rows = [mocks.rows[1], mocks.rows[2], mocks.rows[0]];
      beforeAnimation?.();
      return true;
    });
    configure({ moveFocusedItems: move });
    await key('ArrowUp', { altKey: true });
    expect(move).toHaveBeenCalledWith(-1, ['b', 'c'], expect.any(Function));
    expect(state.focusedItemIndex).toBe(0);
    expect(mocks.rows[0].classList.contains('keyboard-focused')).toBe(true);
    expect(selected).toEqual(['b', 'c']);
  });

  it('activates selected links once without also activating the focused link', async () => {
    mocks.rows = [row('a'), row('b')];
    selected = ['a', 'b'];
    keyboard.focusItem(0);
    const open = vi.fn();
    configure({ openSelectedLinks: open });
    await key('Enter');
    expect(open).toHaveBeenCalledOnce();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('single selected Backspace does not delete the focused row a second time', async () => {
    mocks.rows = [row('a'), row('b')];
    selected = ['a'];
    keyboard.focusItem(0);
    const remove = vi.fn(async () => true);
    configure({ deleteItem: remove });
    await key('Backspace');
    expect(remove).toHaveBeenCalledExactlyOnceWith('a');
  });

  it('Escape at root removes only the keyboard focus', async () => {
    mocks.rows = [row('a')];
    keyboard.focusItem(0);
    const navigate = vi.fn();
    configure({ navigateToFolder: navigate });
    await key('Escape');
    expect(state.focusedItemIndex).toBe(-1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('returns to the parent and requests focus on the folder just closed', async () => {
    state.setCurrentFolderId('nested');
    mocks.bookmarks.set('nested', { id: 'nested', title: 'Nested', parentId: 'parent' });
    const navigate = vi.fn();
    configure({ navigateToFolder: navigate });
    await key('ArrowLeft');
    expect(navigate).toHaveBeenCalledWith('parent', true, true, false, 'nested');
  });
});

describe('search Ask targets and focused results', () => {
  it('preserves the original query on Search → ChatGPT → Search → results navigation', () => {
    mocks.rows = [row('a')];
    state.setIsSearchMode(true);
    state.setOriginalSearchQuery('my original query');
    keyboard.focusItem(0);
    keyboard.focusPreviousItem();
    expect(state.focusedItemIndex).toBe(-1);
    expect(mocks.showAsk).toHaveBeenLastCalledWith('search');
    keyboard.focusPreviousItem();
    expect(state.focusedItemIndex).toBe(-2);
    expect(mocks.showAsk).toHaveBeenLastCalledWith('chatgpt');
    expect(controls.get('search-input')!.value).toBe('my original query');
    keyboard.focusNextItem();
    expect(state.focusedItemIndex).toBe(-1);
    keyboard.focusNextItem();
    expect(state.focusedItemIndex).toBe(0);
  });

  it('opens the ChatGPT input target using the original typed text', async () => {
    mocks.rows = [row('a')];
    state.setIsSearchMode(true);
    state.setSearchQuery('a & b');
    state.setOriginalSearchQuery('a & b');
    state.setFocusedItemIndex(-2);
    await key('Enter', { ctrlKey: true });
    expect(mocks.ask).toHaveBeenCalledWith('a & b', 'chatgpt', true);
  });
});

describe('clipboard and input safety', () => {
  it('copies selected links and ignores folders', async () => {
    mocks.rows = [row('folder', 'folder'), row('a'), row('b')];
    selected = ['folder', 'a', 'b'];
    await key('c', { metaKey: true });
    expect(mocks.copied).toHaveBeenCalledWith('https://a.test\nhttps://b.test', 'Links copied');
  });

  it('does not delete selected links when copying for cut fails', async () => {
    mocks.rows = [row('a')];
    selected = ['a'];
    const cut = vi.fn(async () => true);
    configure({ cutBookmarks: cut });
    mocks.copied.mockResolvedValue(false);
    await key('x', { ctrlKey: true });
    expect(cut).not.toHaveBeenCalled();
  });

  it('leaves cut, delete, undo and printable typing to a focused input', async () => {
    mocks.rows = [row('a')];
    selected = ['a'];
    active = controls.get('search-input')!;
    const cut = vi.fn(async () => true);
    const remove = vi.fn();
    const undo = vi.fn();
    const search = vi.fn();
    configure({ cutBookmarks: cut, deleteItem: remove, undo, enterSearchMode: search });
    await key('x', { metaKey: true });
    await key('Backspace');
    await key('z', { metaKey: true });
    await key('q');
    expect(cut).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(undo).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
  });

  it('keeps theme-picker navigation out of the underlying list', async () => {
    mocks.rows = [row('a'), row('b')];
    keyboard.focusItem(0);
    const moveTheme = vi.fn();
    configure({ isThemePickerOpen: () => true, moveThemePickerSelection: moveTheme });
    await key('ArrowDown');
    expect(moveTheme).toHaveBeenCalledWith('ArrowDown');
    expect(state.focusedItemIndex).toBe(0);
  });
});
