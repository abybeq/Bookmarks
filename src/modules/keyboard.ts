// ============================================
// KEYBOARD MODULE (Chrome Native Bookmarks)
// Handles keyboard shortcuts and navigation
// ============================================

import {
  currentFolderId, isSearchMode, searchQuery, focusedItemIndex, setFocusedItemIndex,
  originalSearchQuery, ROOT_FOLDER_ID
} from './state';
import { isUrl, navigateToUrl, openAskTarget } from './utils';
import { copyLinkToClipboard, getBookmarkById } from './storage';
import { getFolderById } from './navigation';
import {
  getNavigableItems, setSearchIcon, setSearchResultType, showAskTarget, showMoreHistory,
  markSearchFocusNavigated
} from './search';
import { required, closest } from '../dom';
import type { Bookmark } from '../types/data';

type ActionResult = void | boolean;
type ActionCallback = () => ActionResult | Promise<ActionResult>;

/** UI controllers supply their actions; keyboard handling never writes browser data directly. */
export interface KeyboardCallbacks {
  navigateToFolder: (folderId: string, pushState?: boolean, autoFocusFirst?: boolean,
    restoreFullPath?: boolean, restoreFocusItemId?: string | null) => void | Promise<void>;
  exitSearchMode: () => void;
  enterSearchMode: (initialChar?: string) => void;
  deleteItem: (itemId: string) => ActionResult | Promise<ActionResult>;
  selectAll: ActionCallback;
  openSelectedLinks: ActionCallback;
  clearSelection: () => void;
  openDeleteModal: (itemId: string) => void | Promise<void>;
  openDeleteModalMultiple: (itemIds: string[]) => void | Promise<void>;
  getSelectionSize: () => number;
  getSelectedIds: () => string[];
  cutBookmarks: (itemIds: string[]) => boolean | Promise<boolean>;
  undo: ActionCallback;
  hideContextMenu: () => void;
  isContextMenuActive: () => boolean;
  showContextMenuFromKeyboard: () => void | Promise<void>;
  hideThemePicker: () => void;
  isThemePickerOpen: () => boolean;
  moveThemePickerSelection: (key: string) => void;
  confirmThemePickerSelection: () => void;
  setItemSelection: (itemIds: string[]) => void;
  moveFocusedItems: (direction: number, itemIds: string[], beforeAnimation?: () => void) => boolean | Promise<boolean>;
  updateListHighlight: (item: HTMLElement | null, options?: { animate?: boolean }) => void;
}

let searchInput: HTMLInputElement | null = null;
let itemsGrid: HTMLElement | null = null;
let callbacks: Partial<KeyboardCallbacks> = {};
let keyboardSelectionAnchorId: string | null = null;

function isEditingText(element: Element | null): boolean {
  return element instanceof HTMLElement &&
    (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable);
}

const FOCUSED_ITEM_TOP_GAP = 140;
const FOCUSED_ITEM_BOTTOM_GAP = 48;

async function getSelectedBookmarks() {
  if (!callbacks.getSelectedIds) return [];

  const selectedIds = callbacks.getSelectedIds();
  if (!selectedIds || selectedIds.length === 0) {
    return [];
  }

  const bookmarks: (Bookmark & { url: string })[] = [];
  for (const id of selectedIds) {
    const bookmark = await getBookmarkById(id);
    if (bookmark && bookmark.url) {
      bookmarks.push({ ...bookmark, url: bookmark.url });
    }
  }

  return bookmarks;
}

async function getSelectedBookmarkUrls() {
  return (await getSelectedBookmarks()).map(bookmark => bookmark.url);
}

export function initKeyboardElements() {
  searchInput = required<HTMLInputElement>('search-input');
  itemsGrid = required('items-grid');
}

export function setKeyboardCallbacks(nextCallbacks: Partial<KeyboardCallbacks>): void {
  callbacks = nextCallbacks;
}

// ============================================
// FOCUS MANAGEMENT
// ============================================

export function clearItemFocus() {
  document.getElementById('more-toggle')?.classList.remove('keyboard-focused');
  if (!itemsGrid) return;
  itemsGrid.querySelectorAll('.list-item.keyboard-focused').forEach(el => {
    el.classList.remove('keyboard-focused');
  });
}

// More is a navigation destination, but never a selectable bookmark or search result.
function getKeyboardItems() {
  const items = getNavigableItems();
  const more = document.getElementById('more-toggle');
  return more ? [...items, more] : items;
}

function getKeyboardIndex(items: HTMLElement[]) {
  // A delayed search reply can insert rows before the fixed More button.
  return document.getElementById('more-toggle')?.classList.contains('keyboard-focused')
    ? items.length - 1 : focusedItemIndex;
}

export function focusMoreButton() {
  focusItem(getKeyboardItems().length - 1);
}

function getFocusedItemScrollDelta(item: HTMLElement) {
  const rect = item.getBoundingClientRect();
  const bottomBoundary = window.innerHeight - FOCUSED_ITEM_BOTTOM_GAP;

  if (rect.bottom > bottomBoundary) {
    return rect.bottom - bottomBoundary;
  }
  if (rect.top < FOCUSED_ITEM_TOP_GAP) return rect.top - FOCUSED_ITEM_TOP_GAP;
  return 0;
}

export function keepFocusedItemVisible(item: HTMLElement, scrollDelta = getFocusedItemScrollDelta(item)) {
  if (scrollDelta !== 0) {
    window.scrollBy({ top: scrollDelta, behavior: 'auto' });
  }
}

export function focusItem(index: number, updateInputWithSuggestion = false) {
  const navigableItems = getKeyboardItems();
  if (navigableItems.length === 0) return;

  if (isSearchMode && updateInputWithSuggestion) markSearchFocusNavigated();
  clearItemFocus();

  if (index < 0) index = 0;
  if (index >= navigableItems.length) index = navigableItems.length - 1;

  setFocusedItemIndex(index);
  const item = navigableItems[focusedItemIndex];
  item.classList.add('keyboard-focused');
  if (item.id === 'more-toggle') {
    if (isSearchMode) markSearchFocusNavigated();
    callbacks.clearSelection?.();
    callbacks.updateListHighlight?.(null);
    item.focus({ preventScroll: true });
    return;
  }
  if (document.activeElement === document.getElementById('more-toggle')) {
    if (isSearchMode) searchInput?.focus({ preventScroll: true });
    else (document.activeElement as HTMLElement).blur();
  }
  const scrollDelta = getFocusedItemScrollDelta(item);
  callbacks.updateListHighlight?.(item, { animate: scrollDelta === 0 });

  updateSearchIconForFocusedItem(item);

  if (updateInputWithSuggestion && isSearchMode && item.classList.contains('suggestion-item')) {
    const suggestionText = item.dataset.suggestion;
    if (suggestionText && searchInput) {
      searchInput.value = suggestionText;
    }
  }

  keepFocusedItemVisible(item, scrollDelta);
}

export function focusItemById(itemId: string, resetSelectionAnchor = false) {
  const index = getNavigableItems().findIndex(item => item.dataset.itemId === String(itemId));
  if (index < 0) return false;

  if (resetSelectionAnchor) keyboardSelectionAnchorId = null;
  focusItem(index);
  return true;
}

function extendKeyboardSelection(direction: number) {
  const items = getNavigableItems();
  if (items.length === 0 || !callbacks.setItemSelection) return;

  const selectedIds = new Set(callbacks.getSelectedIds?.() || []);
  let currentIndex = focusedItemIndex;
  const selectedIndexes = items
    .map((item, index) => selectedIds.has(item.dataset.itemId ?? '') ? index : -1)
    .filter(index => index >= 0);

  if (currentIndex < 0 || currentIndex >= items.length) {
    currentIndex = selectedIndexes.length > 0
      ? (direction > 0 ? Math.max(...selectedIndexes) : Math.min(...selectedIndexes))
      : (direction > 0 ? 0 : items.length - 1);
  }

  let anchorIndex = items.findIndex(item => item.dataset.itemId === keyboardSelectionAnchorId);
  if (anchorIndex < 0) {
    if (selectedIndexes.length > 1) {
      const firstSelected = Math.min(...selectedIndexes);
      const lastSelected = Math.max(...selectedIndexes);
      anchorIndex = currentIndex === firstSelected ? lastSelected : firstSelected;
    } else {
      anchorIndex = currentIndex;
    }
    keyboardSelectionAnchorId = items[anchorIndex]?.dataset.itemId || null;
  }
  const nextIndex = Math.min(Math.max(currentIndex + direction, 0), items.length - 1);
  const rangeStart = Math.min(anchorIndex, nextIndex);
  const rangeEnd = Math.max(anchorIndex, nextIndex);
  const rangeIds = items.slice(rangeStart, rangeEnd + 1).flatMap(item => item.dataset.itemId ? [item.dataset.itemId] : []);
  callbacks.setItemSelection(rangeIds);
  focusItem(nextIndex);
}

export function updateSearchIconForFocusedItem(item: HTMLElement) {
  if (!isSearchMode) return;

  const itemType = item.dataset.type;
  setSearchResultType(itemType ?? '');

  if (itemType === 'history-more') {
    setSearchIcon('history');
    return;
  }

  if (item.classList.contains('url-item')) {
    const url = item.dataset.url;
    if (url) {
      setSearchIcon('website', url);
    } else {
      setSearchIcon('globe');
    }
    return;
  }

  if (itemType === 'folder') {
    setSearchIcon('folder');
    return;
  }

  if (itemType === 'link') {
    const href = item.getAttribute('href');
    if (href) {
      setSearchIcon('bookmark', href);
    } else {
      setSearchIcon('link');
    }
    return;
  }

  if (item.classList.contains('browser-history-item')) {
    const href = item.getAttribute('href');
    if (href) {
      setSearchIcon('bookmark', href);
    } else {
      setSearchIcon('history');
    }
    return;
  }

  if (item.classList.contains('chrome-page-item') || itemType === 'chrome-page') {
    const href = item.getAttribute('href');
    if (href) {
      setSearchIcon('bookmark', href);
    } else {
      setSearchIcon('globe');
    }
    return;
  }

  if (item.classList.contains('suggestion-item')) {
    showAskTarget(item.dataset.provider ?? 'search');
    return;
  }

  setSearchIcon('search');
}

export function focusNextItem() {
  const navigableItems = getKeyboardItems();
  if (navigableItems.length === 0) return;
  const index = getKeyboardIndex(navigableItems);

  if (isSearchMode && index === -2) {
    focusAskTarget(-1);
  } else if (index < 0) {
    focusItem(0, true);
  } else if (index < navigableItems.length - 1) {
    focusItem(index + 1, true);
  }
}

// Negative indexes represent Ask targets in the input above the results:
// -1 = Search, -2 = ChatGPT. Down reverses the same path back to results.
function focusAskTarget(index: -1 | -2) {
  if (!searchInput) return;
  markSearchFocusNavigated();
  searchInput.value = originalSearchQuery;
  clearItemFocus();
  setFocusedItemIndex(index);
  callbacks.updateListHighlight?.(null);
  searchInput.focus();
  searchInput.selectionStart = searchInput.selectionEnd = originalSearchQuery.length;
  showAskTarget(index === -2 ? 'chatgpt' : 'search');
  window.scrollTo({ top: 0, behavior: 'auto' });
}

export function focusPreviousItem() {
  const navigableItems = getKeyboardItems();
  if (navigableItems.length === 0) return;
  const index = getKeyboardIndex(navigableItems);

  if (index <= 0) {
    if (isSearchMode && originalSearchQuery !== undefined && searchInput) {
      focusAskTarget(index === 0 ? -1 : -2);
    }
  } else {
    focusItem(index - 1, true);
  }
}

export function focusAdjacentGroup(direction: number) {
  if (focusedItemIndex < 0) return false;

  const navigableItems = getKeyboardItems();
  const currentItem = navigableItems[getKeyboardIndex(navigableItems)];
  const currentSection = currentItem?.closest('.list-section, #more-bar');
  if (!currentSection) return false;

  const firstItemIndexes: { section: Element; index: number }[] = [];
  let previousSection: Element | null = null;
  navigableItems.forEach((item, index) => {
    const section = item.closest('.list-section, #more-bar');
    if (section && section !== previousSection) {
      firstItemIndexes.push({ section, index });
      previousSection = section;
    }
  });

  const currentSectionIndex = firstItemIndexes.findIndex(({ section }) => section === currentSection);
  const target = firstItemIndexes[currentSectionIndex + direction];
  if (!target) return false;

  focusItem(target.index, true);
  return true;
}

export async function activateFocusedItem(openInNewTab = false) {
  const navigableItems = getNavigableItems();
  if (focusedItemIndex < 0 || focusedItemIndex >= navigableItems.length) return;

  const item = navigableItems[focusedItemIndex];
  const itemId = item.dataset.itemId;
  const itemType = item.dataset.type;

  if (itemType === 'history-more') {
    await showMoreHistory(true);
    return;
  }

  if (item.classList.contains('url-item')) {
    const url = item.dataset.url;
    if (url) {
      navigateToUrl(url, openInNewTab);
    }
    return;
  }

  if (item.classList.contains('suggestion-item')) {
    const suggestion = item.dataset.suggestion;
    if (suggestion) {
      openAskTarget(suggestion, item.dataset.provider ?? 'search', openInNewTab);
    }
    return;
  }

  if (item.classList.contains('browser-history-item')) {
    const href = item.getAttribute('href');
    if (href) {
      navigateToUrl(href, openInNewTab);
    }
    return;
  }

  if (item.classList.contains('chrome-page-item') || itemType === 'chrome-page') {
    const href = item.getAttribute('href');
    if (href) {
      navigateToUrl(href, openInNewTab);
    }
    return;
  }

  if (itemType === 'folder') {
    const openedFromSearch = isSearchMode;
    if (openedFromSearch && callbacks.exitSearchMode) {
      callbacks.exitSearchMode();
    }
    if (callbacks.navigateToFolder && itemId) {
      await callbacks.navigateToFolder(itemId, true, true, openedFromSearch);
    }
  } else if (itemType === 'link') {
    const href = item.getAttribute('href');
    if (href) {
      navigateToUrl(href, openInNewTab);
    }
  }
}

export function resetKeyboardFocus() {
  keyboardSelectionAnchorId = null;
  setFocusedItemIndex(-1);
  clearItemFocus();
  if (document.activeElement === document.getElementById('more-toggle')) {
    (document.activeElement as HTMLElement).blur();
  }
  callbacks.updateListHighlight?.(null);

  if (isSearchMode && searchQuery.trim()) {
    const queryIsUrl = isUrl(searchQuery);
    setSearchIcon(queryIsUrl ? 'globe' : 'search');
  }
  setSearchResultType();
}

export async function deleteFocusedItem() {
  const navigableItems = getNavigableItems();
  if (focusedItemIndex < 0 || focusedItemIndex >= navigableItems.length) return;

  const item = navigableItems[focusedItemIndex];
  const itemId = item.dataset.itemId;
  const itemType = item.dataset.type;

  if (itemType === 'folder') {
    if (callbacks.openDeleteModal && itemId) {
      void callbacks.openDeleteModal(itemId);
    }
  } else {
    if (callbacks.deleteItem && itemId) {
      await callbacks.deleteItem(itemId);
    }

    const newItems = getNavigableItems();
    if (newItems.length === 0) {
      resetKeyboardFocus();
    } else if (focusedItemIndex >= newItems.length) {
      focusItem(newItems.length - 1);
    } else {
      focusItem(focusedItemIndex);
    }
  }
}

// ============================================
// KEYBOARD EVENT HANDLER
// ============================================

export function initKeyboardShortcuts() {

  const deleteModalOverlay = required('delete-modal-overlay');

  document.addEventListener('keydown', async (e) => {
    const more = document.getElementById('more-toggle');
    if (more && document.activeElement === more) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') {
        e.preventDefault();
        more.click();
        return;
      }
      // Bookmark operations must not act on the row previously focused before More.
      if (e.key === 'Backspace' || e.key === 'Delete' ||
          ((e.metaKey || e.ctrlKey) && ['a', 'c', 'x', 'e'].includes(e.key.toLowerCase()))) {
        e.preventDefault();
        return;
      }
    }
    // Escape key
    if (e.key === 'Escape') {
      if (callbacks.isContextMenuActive && callbacks.isContextMenuActive()) {
        if (callbacks.hideContextMenu) callbacks.hideContextMenu();
        return;
      }

      if (callbacks.isThemePickerOpen && callbacks.isThemePickerOpen()) {
        e.preventDefault();
        if (callbacks.hideThemePicker) callbacks.hideThemePicker();
        if (more?.classList.contains('keyboard-focused')) focusMoreButton();
        return;
      }

      if (callbacks.getSelectionSize && callbacks.getSelectionSize() > 0) {
        keyboardSelectionAnchorId = null;
        if (callbacks.clearSelection) callbacks.clearSelection();
        return;
      }

      if (isSearchMode) {
        if (callbacks.exitSearchMode) callbacks.exitSearchMode();
        return;
      }

      if (deleteModalOverlay.classList.contains('active')) {
        deleteModalOverlay.classList.remove('active');
        return;
      }

      if (currentFolderId === ROOT_FOLDER_ID && focusedItemIndex >= 0) {
        e.preventDefault();
        resetKeyboardFocus();
        return;
      }

      // Navigate to parent folder
      if (currentFolderId !== ROOT_FOLDER_ID && callbacks.navigateToFolder) {
        const folderIdToRestore = currentFolderId;
        const currentFolder = await getFolderById(currentFolderId);
        const parentFolderId = currentFolder ? currentFolder.parentId : ROOT_FOLDER_ID;
        callbacks.navigateToFolder(parentFolderId || ROOT_FOLDER_ID, true, true, false, folderIdToRestore);
      }
    }

    if (callbacks.isThemePickerOpen?.()) {
      const navigationKeys = [
        'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'
      ];

      if (navigationKeys.includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        callbacks.moveThemePickerSelection?.(e.key);
        return;
      }

      if (e.key === 'Enter' || e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        callbacks.confirmThemePickerSelection?.();
        if (!callbacks.isThemePickerOpen?.() && more?.classList.contains('keyboard-focused')) focusMoreButton();
        return;
      }
    }

    // Open the relevant context menu without leaving the keyboard flow.
    if ((e.metaKey || e.ctrlKey) && (e.code === 'KeyE' || e.key.toLowerCase() === 'e')) {
      const activeElement = document.activeElement;
      const isInputFocused = isEditingText(activeElement);
      const isModalOpen = deleteModalOverlay.classList.contains('active');

      if (!isInputFocused && !isModalOpen && callbacks.showContextMenuFromKeyboard) {
        e.preventDefault();
        await callbacks.showContextMenuFromKeyboard();
        return;
      }
    }

    // Select all with Cmd/Ctrl + A
    if ((e.metaKey || e.ctrlKey) && e.key === 'a') {
      const activeElement = document.activeElement;
      const isInputFocused = isEditingText(activeElement);

      const isModalOpen = deleteModalOverlay.classList.contains('active');

      if (!isInputFocused && !isModalOpen && !isSearchMode && callbacks.selectAll) {
        e.preventDefault();
        callbacks.selectAll();
      }
    }

    // Copy focused/selected bookmarks with Cmd/Ctrl + C
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
      const activeElement = document.activeElement;
      const isInputFocused = isEditingText(activeElement);

      const isModalOpen = deleteModalOverlay.classList.contains('active');

      if (!isInputFocused && !isModalOpen) {
        const bookmarkUrls = await getSelectedBookmarkUrls();

        if (bookmarkUrls.length > 0) {
          e.preventDefault();
          const successMessage = bookmarkUrls.length > 1 ? 'Links copied' : 'Link copied';
          copyLinkToClipboard(bookmarkUrls.join('\n'), successMessage);
          return;
        }

        const navigableItems = getNavigableItems();
        if (focusedItemIndex >= 0 && focusedItemIndex < navigableItems.length) {
          const item = navigableItems[focusedItemIndex];
          if (item.dataset.type === 'link') {
            const itemId = item.dataset.itemId;
            const focusedBookmark = await getBookmarkById(itemId ?? '');
            const url = focusedBookmark?.url || item.getAttribute('href');
            if (url) {
              e.preventDefault();
              copyLinkToClipboard(url);
              return;
            }
          }
        }
      }
    }

    // Cut focused/selected bookmarks with Cmd/Ctrl + X
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'x') {
      const activeElement = document.activeElement;
      const isInputFocused = isEditingText(activeElement);
      const isModalOpen = deleteModalOverlay.classList.contains('active');

      if (!isInputFocused && !isModalOpen && !isSearchMode && callbacks.cutBookmarks) {
        let bookmarks = await getSelectedBookmarks();

        if (bookmarks.length === 0) {
          const item = getNavigableItems()[focusedItemIndex];
          if (item?.dataset.type === 'link') {
            const bookmark = await getBookmarkById(item.dataset.itemId ?? '');
            if (bookmark?.url) bookmarks = [{ ...bookmark, url: bookmark.url }];
          }
        }

        if (bookmarks.length > 0) {
          e.preventDefault();
          const copied = await copyLinkToClipboard(
            bookmarks.map(bookmark => bookmark.url).join('\n'),
            null
          );
          if (copied) {
            await callbacks.cutBookmarks(bookmarks.map(bookmark => bookmark.id));
          }
          return;
        }
      }
    }

    // Undo with Cmd/Ctrl + Z
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      const activeElement = document.activeElement;
      const isInputFocused = isEditingText(activeElement);

      const isModalOpen = deleteModalOverlay.classList.contains('active');

      if (!isInputFocused && !isModalOpen && callbacks.undo) {
        e.preventDefault();
        callbacks.undo();
        return;
      }
    }

    // Delete selected items
    if (e.key === 'Delete' || e.key === 'Backspace') {
      const activeElement = document.activeElement;
      const isInputFocused = isEditingText(activeElement);

      const isModalOpen = deleteModalOverlay.classList.contains('active');

      const selectionSize = callbacks.getSelectionSize ? callbacks.getSelectionSize() : 0;

      if (!isInputFocused && !isModalOpen && selectionSize > 0 && !isSearchMode) {
        e.preventDefault();
        if (selectionSize > 1) {
          if (callbacks.openDeleteModalMultiple && callbacks.getSelectedIds) {
            callbacks.openDeleteModalMultiple(callbacks.getSelectedIds());
          }
        } else {
          const selectedIds = callbacks.getSelectedIds ? callbacks.getSelectedIds() : [];
          const itemId = selectedIds[0];
          if (!itemId) return;
          const bookmark = await getBookmarkById(itemId ?? '');
          if (bookmark && !bookmark.url) {
            // It's a folder
            if (callbacks.openDeleteModal) callbacks.openDeleteModal(itemId);
          } else if (callbacks.deleteItem) {
            callbacks.deleteItem(itemId);
          }
          if (callbacks.clearSelection) callbacks.clearSelection();
        }
        return;
      }
    }

    // Enter key opens selected links
    if (e.key === 'Enter') {
      const activeElement = document.activeElement;
      const isInputFocused = isEditingText(activeElement);

      const isModalOpen = deleteModalOverlay.classList.contains('active');

      const selectionSize = callbacks.getSelectionSize ? callbacks.getSelectionSize() : 0;

      if (!isInputFocused && !isModalOpen && selectionSize > 0 && !isSearchMode) {
        e.preventDefault();
        if (callbacks.openSelectedLinks) void callbacks.openSelectedLinks();
        return;
      }
    }

    // Arrow key navigation
    const isModalOpen = deleteModalOverlay.classList.contains('active');

    if (!isModalOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const activeElement = document.activeElement;
      const isSearchInputFocused = activeElement === searchInput;
      const isOtherInputFocused = isEditingText(activeElement) && !isSearchInputFocused;

      if (!isOtherInputFocused) {
        e.preventDefault();
        if (e.altKey && !isSearchMode) {
          const focusedId = getNavigableItems()[focusedItemIndex]?.dataset.itemId;
          const selectedIds = callbacks.getSelectedIds?.() || [];
          const focusedIds = selectedIds.length > 0
            ? selectedIds
            : (focusedId ? [focusedId] : []);
          keyboardSelectionAnchorId = null;
          if (focusedIds.length > 0) await callbacks.moveFocusedItems?.(
            e.key === 'ArrowDown' ? 1 : -1,
            focusedIds,
            () => { if (focusedId) focusItemById(focusedId); }
          );
        } else if (e.shiftKey && !isSearchMode) {
          extendKeyboardSelection(e.key === 'ArrowDown' ? 1 : -1);
        } else if (e.metaKey && focusedItemIndex >= 0) {
          keyboardSelectionAnchorId = null;
          focusAdjacentGroup(e.key === 'ArrowDown' ? 1 : -1);
        } else if (e.key === 'ArrowDown') {
          keyboardSelectionAnchorId = null;
          if ((callbacks.getSelectionSize?.() || 0) > 0) callbacks.clearSelection?.();
          focusNextItem();
        } else {
          keyboardSelectionAnchorId = null;
          if ((callbacks.getSelectionSize?.() || 0) > 0) callbacks.clearSelection?.();
          focusPreviousItem();
        }
      }
    }

    // Left arrow - go back
    if (e.key === 'ArrowLeft' && !isModalOpen) {
      const activeElement = document.activeElement;
      const isInputFocused = isEditingText(activeElement);

      if (!isInputFocused) {
        e.preventDefault();

        if (isSearchMode && callbacks.exitSearchMode) {
          callbacks.exitSearchMode();
          return;
        }

        if (currentFolderId !== ROOT_FOLDER_ID && callbacks.navigateToFolder) {
          const folderIdToRestore = currentFolderId;
          const currentFolder = await getFolderById(currentFolderId);
          const parentFolderId = currentFolder ? currentFolder.parentId : ROOT_FOLDER_ID;
          callbacks.navigateToFolder(parentFolderId || ROOT_FOLDER_ID, true, true, false, folderIdToRestore);
        }
      }
    }

    // Enter or Right arrow to activate focused item
    if ((e.key === 'Enter' || e.key === 'ArrowRight') && !isModalOpen) {
      const activeElement = document.activeElement;
      const isInputFocused = isEditingText(activeElement);

      if (!isInputFocused || activeElement === searchInput) {
        if (focusedItemIndex >= 0) {
          e.preventDefault();
          const openInNewTab = e.metaKey || e.ctrlKey;
          activateFocusedItem(openInNewTab);
          return;
        }

        if (isSearchMode && searchQuery.trim() && e.key === 'Enter') {
          e.preventDefault();
          const queryToSearch = searchQuery.trim();
          openAskTarget(queryToSearch, focusedItemIndex === -2 ? 'chatgpt' : 'search', e.metaKey || e.ctrlKey);
          return;
        }
      }
    }

    // Backspace to delete focused item
    if (e.key === 'Backspace' && focusedItemIndex >= 0 && !isModalOpen) {
      const activeElement = document.activeElement;
      const isInputFocused = isEditingText(activeElement);

      if (!isInputFocused) {
        e.preventDefault();
        deleteFocusedItem();
      }
    }

    // Trigger search mode on printable character
    if (!isSearchMode) {
      const activeElement = document.activeElement;
      const isInputFocused = isEditingText(activeElement);

      const isPrintableChar = e.key.length === 1 && /\S/.test(e.key);
      const hasModifier = e.metaKey || e.ctrlKey || e.altKey;

      if (isPrintableChar && !hasModifier && !isInputFocused && !isModalOpen && callbacks.enterSearchMode) {
        e.preventDefault();
        callbacks.enterSearchMode(e.key);
      }
    }
  });

  // Menu actions belong to the results, even after the menu is hidden.
  document.addEventListener('click', (e) => {
    if (closest(e.target, '#context-menu, #more-bar, #import-file-input, a[download]')) return;

    const searchBar = document.getElementById('search-bar');
    if (isSearchMode && searchBar && !searchBar.contains(e.target instanceof Node ? e.target : null) && itemsGrid && !itemsGrid.contains(e.target instanceof Node ? e.target : null)) {
      if (callbacks.exitSearchMode) callbacks.exitSearchMode();
    }

    if (focusedItemIndex >= 0 && itemsGrid && !itemsGrid.contains(e.target instanceof Node ? e.target : null)) {
      resetKeyboardFocus();
    }
  });
}
