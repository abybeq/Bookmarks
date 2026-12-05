type DropMode = 'inside' | 'before' | 'after' | 'restore' | null;
interface DragSession {
 rows:HTMLElement[];ids:string[];sources:HTMLElement[];preview:HTMLElement;ghost:HTMLCanvasElement;slot:HTMLElement;controller:AbortController;primaryId:string;retainSelection:boolean;offsetX:number;offsetY:number;
 target:HTMLElement|null;mode:DropMode;candidate:HTMLElement|null;timer:ReturnType<typeof setTimeout>|null;frame:number|null;folderId:string;settling?:boolean;nesting?:boolean;landingSlot?:HTMLElement|null;
 reorderTimer?:ReturnType<typeof setTimeout>|null;reorderCandidate?:{target:HTMLElement;position:DropMode}|null;slotTarget?:HTMLElement|null;slotPosition?:DropMode;
}
import { required, closest, targetElement } from '../dom';
// ============================================
// INTERACTIONS MODULE (Chrome Native Bookmarks)
// Handles modals, context menus, drag-drop, and multi-select
// ============================================

import {
  currentFolderId, setDeletingItemId, setDeletingItemIds, contextMenu, setContextMenu,
  contextMenuItemId, setContextMenuItemId, bodyContextMenu, setBodyContextMenu,
  clearSelectionState, addToSelection, removeFromSelection, hasSelection, getSelectionSize,
  getSelectedIdsArray, isBoxSelecting, setIsBoxSelecting, selectionBox, setSelectionBox,
  selectionBoxElement, setSelectionBoxElement, draggedElement, setDraggedElement, draggedItemType,
  setDraggedItemType, setIsDragging, setDraggedItemIds,
  setDropPosition, setDropTargetElement,
  isSearchMode, ROOT_FOLDER_ID, setInlineFolderMode, setInlineFolderTargetId,
  setInlineFolderParentId, setInlineFolderDraft, setInlineFolderRenameUndoEnabled,
  resetInlineFolderState, setInlineBookmarkMode,
  setInlineBookmarkTargetId, setInlineBookmarkParentId, setInlineBookmarkDraftUrl,
  setInlineBookmarkDraftTitle, resetInlineBookmarkState
} from './state';
import { escapeHtml, showNotification, toastName, getFolderIconSvg, getIconSvg, folderIconOptions, loadFolderIconCatalog } from './utils';
import { deleteHistoryUrl } from './search';
import { isRaindropConnected, isRaindropFolder, isRaindropUnsorted, isPinnedFolder, addFoldersFromMenu, addFoldersToRaindrop, removeFoldersFromMenu,
  deleteFoldersFromRaindrop, confirmRaindropDeletion, setFolderLinkedLocally,
  syncedRootOf, syncedGroupEnd, raindropCollectionIdOf, openFolderInRaindrop } from './raindrop';
import { getIconOptionScrollDelta, searchFolderIcons } from './icon-search';
import {
  getFaviconUrl, copyLinkToClipboard, getBookmarks, getBookmarkById,
  getTotalBookmarkCount, isFolderOrDescendant, saveMoveForUndo, commitGroupChangeForUndo,
  saveCreateFolderFromSelectedForUndo, getFolderIconName, setFolderIconName, moveBookmark, createFolder
} from './storage';

// ============================================
// DOM ELEMENT REFERENCES
// ============================================

let deleteModalOverlay:HTMLElement, deleteModalIcon:HTMLElement, deleteModalTitle:HTMLElement, deleteModalDescription:HTMLElement;
let deleteConfirmBtn:HTMLButtonElement;
let itemsGrid:HTMLElement, breadcrumb:HTMLElement;
let keyboardReorderActive = false;
let folderIconMenu: HTMLElement | null = null;
let raindropMenu: HTMLElement | null = null;
let folderIconMenuItemId: string | null = null;
let folderIconMenuAnchorRect: DOMRect | null = null;
let folderIconMenuOriginalIconName: string | null = null;
let contextMenuAnchorElement: HTMLElement | null = null;
let lastPointerPosition: {x:number;y:number} | null = null;
const FOLDER_ICON_GRID_COLUMNS = 6;
const MENU_ITEM_SELECTOR = '.context-menu-item, .folder-icon-option';

// Callbacks for render functions
let renderItemsCallback: (() => Promise<void>) | null = null;
let renderBreadcrumbCallback: (() => void | Promise<void>) | null = null;
let deleteItemCallback: ((id:string)=>Promise<boolean>) | null = null;

export function setRenderCallbacks(renderItems:()=>Promise<void>, renderBreadcrumb:()=>void | Promise<void>) {
  renderItemsCallback = renderItems;
  renderBreadcrumbCallback = renderBreadcrumb;
}

// ============================================
// INITIALIZATION
// ============================================

export function initInteractionElements() {
  // Delete modal
  deleteModalOverlay = required('delete-modal-overlay');
  deleteModalIcon = required('delete-modal-icon');
  deleteModalTitle = required('delete-modal-title');
  deleteModalDescription = required('delete-modal-description');
  deleteConfirmBtn = required<HTMLButtonElement>('delete-confirm-btn');

  // Grid and breadcrumb
  itemsGrid = required('items-grid');
  breadcrumb = required('breadcrumb');

  // Context menus
  setContextMenu(required('context-menu'));
  setBodyContextMenu(required('body-context-menu'));
  folderIconMenu = required('folder-icon-menu');
  raindropMenu = required('raindrop-menu');

  [contextMenu, bodyContextMenu, folderIconMenu, raindropMenu].forEach(bindMenuHighlights);
}

function ensureMenuHighlights(surface:HTMLElement | null) {
  if (!surface) return;
  for (const kind of ['hover', 'focus']) {
    if (surface.querySelector<HTMLElement>(`:scope > .menu-highlight-${kind}`)) continue;
    const highlight = document.createElement('div');
    highlight.className = `menu-highlight menu-highlight-${kind} menu-highlight-reset`;
    highlight.setAttribute('aria-hidden', 'true');
    surface.prepend(highlight);
  }
}

function getMenuHighlightSurface(item:HTMLElement | null) {
  return item?.closest<HTMLElement>('.folder-icon-grid, .context-menu') || null;
}

function showMenuHighlight(item:HTMLElement, kind:string, animate = true) {
  const surface = getMenuHighlightSurface(item);
  if (!surface) return;
  ensureMenuHighlights(surface);

  const highlight = surface.querySelector<HTMLElement>(`:scope > .menu-highlight-${kind}`);
  if (!highlight) return;

  const surfaceRect = surface.getBoundingClientRect();
  const itemRect = item.getBoundingClientRect();
  // A menu that is just opening is still drawn at scale(0.95). Screen rects include that
  // scale, so convert them back to the menu's own size or the highlight lands off-center.
  const scale = surface.offsetWidth > 0 && surfaceRect.width > 0 ? surfaceRect.width / surface.offsetWidth : 1;
  const startsFresh = !highlight.classList.contains('active');
  const shouldSnap = startsFresh || !animate;
  if (shouldSnap) highlight.classList.add('menu-highlight-reset');

  highlight.style.width = `${itemRect.width / scale}px`;
  highlight.style.height = `${itemRect.height / scale}px`;
  highlight.style.transform = `translate3d(${(itemRect.left - surfaceRect.left) / scale + surface.scrollLeft}px, ${(itemRect.top - surfaceRect.top) / scale + surface.scrollTop}px, 0)`;

  if (shouldSnap) {
    getComputedStyle(highlight).transform;
    highlight.classList.remove('menu-highlight-reset');
  }

  highlight.classList.add('active');
}

function hideMenuHighlight(surface:HTMLElement | null, kind:string) {
  const highlight = surface?.querySelector<HTMLElement>(`:scope > .menu-highlight-${kind}`);
  if (!highlight) return;
  highlight.classList.remove('active');
  highlight.classList.add('menu-highlight-reset');
}

function resetMenuHighlights(menu:HTMLElement | null) {
  menu?.querySelectorAll<HTMLElement>('.menu-highlight').forEach(highlight => {
    highlight.classList.remove('active');
    highlight.classList.add('menu-highlight-reset');
  });
}

function bindMenuHighlights(menu:HTMLElement | null) {
  if (!menu || menu.dataset.highlightsBound === 'true') return;
  menu.dataset.highlightsBound = 'true';

  menu.addEventListener('pointerover', (event) => {
    const item = closest(event.target, MENU_ITEM_SELECTOR);
    if (item && menu.contains(item)) showMenuHighlight(item, 'hover');
  });

  menu.addEventListener('pointerout', (event) => {
    const item = closest(event.target, MENU_ITEM_SELECTOR);
    if (!item || !menu.contains(item)) return;
    const nextItem = closest(event.relatedTarget, MENU_ITEM_SELECTOR);
    if (nextItem && menu.contains(nextItem)) return;
    hideMenuHighlight(getMenuHighlightSurface(item), 'hover');
  });

  menu.addEventListener('pointerleave', () => {
    const surface = menu.querySelector<HTMLElement>('.folder-icon-grid') || menu;
    hideMenuHighlight(surface, 'hover');
  });

  menu.addEventListener('focusin', (event) => {
    const item = closest(event.target, MENU_ITEM_SELECTOR);
    if (item && menu.contains(item)) showMenuHighlight(item, 'focus');
  });

  menu.addEventListener('focusout', (event) => {
    const item = closest(event.target, MENU_ITEM_SELECTOR);
    if (!item || !menu.contains(item)) return;
    const nextItem = closest(event.relatedTarget, MENU_ITEM_SELECTOR);
    if (nextItem && menu.contains(nextItem)) return;
    hideMenuHighlight(getMenuHighlightSurface(item), 'focus');
  });
}

// ============================================
// INLINE FOLDER CREATE/RENAME
// ============================================

export function startInlineFolderCreate() {
  if (isSearchMode) return;
  resetInlineBookmarkState();
  resetInlineFolderState();
  setInlineFolderMode('create');
  setInlineFolderParentId(currentFolderId);
  setInlineFolderTargetId(null);
  setInlineFolderDraft('');
  if (renderItemsCallback) renderItemsCallback();
  if (renderBreadcrumbCallback) renderBreadcrumbCallback();
}

export function startInlineFolderRename(folderId:string) {
  // Raindrop's Unsorted and read-only collections keep their names.
  if (isPinnedFolder(folderId)) return;
  getBookmarkById(folderId).then(folder => {
    if (!folder) return;
    enterInlineFolderRename(folder);
  });
}

function enterInlineFolderRename(folder:chrome.bookmarks.BookmarkTreeNode, { undoEnabled = true } = {}) {
  resetInlineBookmarkState();
  resetInlineFolderState();
  setInlineFolderMode('rename');
  setInlineFolderTargetId(folder.id);
  setInlineFolderParentId(folder.parentId ?? currentFolderId);
  setInlineFolderDraft(folder.title || '');
  setInlineFolderRenameUndoEnabled(undoEnabled);
  if (renderItemsCallback) return renderItemsCallback();
}

// ============================================
// INLINE BOOKMARK CREATE/EDIT
// ============================================

export function startInlineBookmarkCreate() {
  if (isSearchMode) return;
  resetInlineFolderState();
  resetInlineBookmarkState();
  setInlineBookmarkMode('create');
  setInlineBookmarkParentId(currentFolderId);
  setInlineBookmarkTargetId(null);
  setInlineBookmarkDraftUrl('');
  setInlineBookmarkDraftTitle('');
  if (renderItemsCallback) renderItemsCallback();
  if (renderBreadcrumbCallback) renderBreadcrumbCallback();
}

export function startInlineBookmarkEdit(bookmarkId:string) {
  getBookmarkById(bookmarkId).then(bookmark => {
    if (!bookmark || !bookmark.url) return;
    resetInlineFolderState();
    resetInlineBookmarkState();
    setInlineBookmarkMode('edit');
    setInlineBookmarkTargetId(bookmarkId);
    setInlineBookmarkParentId(bookmark.parentId ?? currentFolderId);
    setInlineBookmarkDraftUrl(bookmark.url || '');
    setInlineBookmarkDraftTitle(bookmark.title || '');
    if (renderItemsCallback) renderItemsCallback();
  });
}

// ============================================
// DELETE MODAL
// ============================================

function getDeletedBookmarkCopy(count:number) {
  return `${count} ${count === 1 ? 'bookmark' : 'bookmarks'} will be deleted`;
}

function setDeleteModalContent({ title, bookmarkCount, iconName }: {title:string;bookmarkCount:number;iconName:string}) {
  deleteModalTitle.textContent = title;
  deleteModalDescription.textContent = getDeletedBookmarkCopy(bookmarkCount);
  deleteModalIcon.innerHTML = getFolderIconSvg(iconName);
}

export async function openDeleteModal(itemId:string) {
  if (isPinnedFolder(itemId)) { showNotification('This folder can\'t be deleted'); return; }
  const item = await getBookmarkById(itemId);
  if (!item) return;

  const isFolder = !item.url;
  const bookmarkCount = isFolder ? await getTotalBookmarkCount(itemId) : 1;

  if (isFolder && bookmarkCount === 0 && deleteItemCallback) {
    await deleteItemCallback(itemId);
    return;
  }

  setDeletingItemId(itemId);
  setDeletingItemIds([itemId]);

  setDeleteModalContent({
    title: `Delete ${item.title}?`,
    bookmarkCount,
    iconName: isFolder ? getFolderIconName(itemId) : 'bookmark'
  });
  deleteModalOverlay.classList.add('active');

  setTimeout(() => deleteConfirmBtn.focus(), 50);
}

export async function openDeleteModalMultiple(itemIds:string[]) {
  // Unsorted and read-only Raindrop folders are skipped, never deleted.
  itemIds = (itemIds ?? []).filter(id => !isPinnedFolder(id));
  if (itemIds.length === 0) return;
  if (itemIds.length === 1) return openDeleteModal(itemIds[0]);

  const items = (await Promise.all(itemIds.map(getBookmarkById))).filter((item): item is chrome.bookmarks.BookmarkTreeNode => item !== null);
  if (items.length === 0) return;

  setDeletingItemIds(itemIds);
  setDeletingItemId(itemIds[0]);

  const folders = items.filter(item => !item.url);
  const bookmarkCount = (await Promise.all(items.map(item => (
    item.url ? 1 : getTotalBookmarkCount(item.id)
  )))).reduce((total, count) => total + count, 0);
  const allFolders = folders.length === items.length;
  const noun = allFolders ? 'folders' : 'items';

  setDeleteModalContent({
    title: `Delete ${items.length} ${noun}?`,
    bookmarkCount,
    iconName: folders.length === 0 ? 'bookmark' : allFolders ? 'folder-closed' : 'trash-can'
  });

  deleteModalOverlay.classList.add('active');

  setTimeout(() => deleteConfirmBtn.focus(), 50);
}

export function closeDeleteModal() {
  deleteModalOverlay.classList.remove('active');
  setDeletingItemId(null);
  setDeletingItemIds([]);
}

// ============================================
// CONTEXT MENU
// ============================================

export function initContextMenu(deleteItemFn:(id:string)=>Promise<boolean>, navigateToFolder:(folderId:string,pushState?:boolean,autoFocusFirst?:boolean,restoreFullPath?:boolean,restoreFocusItemId?:string|null)=>Promise<void>, exitSearchMode:()=>void) {
  deleteItemCallback = deleteItemFn;

  document.addEventListener('pointermove', (e) => {
    lastPointerPosition = { x: e.clientX, y: e.clientY };
  }, { passive: true });

  for (const menu of [contextMenu, bodyContextMenu, raindropMenu]) {
    menu?.addEventListener('keydown', handleContextMenuKeydown);
  }
  raindropMenu?.addEventListener('click', event => {
    if (closest(event.target, '.context-menu-item')) hideContextMenu();
  });

  // Raindrop: link local top-level folders, or remove linked ones. With several
  // rows selected, each button takes the selected folders it applies to.
  required('context-raindrop-add').addEventListener('click', async () => {
    const itemId = contextMenuItemId;
    hideContextMenu();
    if (!itemId) return;
    const { local } = await raindropMenuTargets(itemId);
    if (local.length > 1) clearSelection();
    await addFoldersFromMenu(local);
  });
  required('context-raindrop-open').addEventListener('click', () => {
    const itemId = contextMenuItemId;
    hideContextMenu();
    if (itemId) void openFolderInRaindrop(itemId);
  });
  required('context-raindrop-remove').addEventListener('click', async () => {
    const itemId = contextMenuItemId;
    hideContextMenu();
    if (!itemId) return;
    const { synced } = await raindropMenuTargets(itemId);
    if (synced.length > 1) clearSelection();
    await removeFoldersFromMenu(synced);
  });

  // Open all menu item
  required('context-open-all').addEventListener('click', async () => {
    // Capture itemId before any async work, as hideContextMenu() clears it during event propagation
    const itemId = contextMenuItemId;
    hideContextMenu();

    if (getSelectionSize() > 1 && itemId && hasSelection(itemId)) {
      await openSelectedLinks();
    } else if (itemId) {
      openAllLinksInFolder(itemId);
    }
  });

  // Copy link
  required('context-copy-link').addEventListener('click', async () => {
    // Capture the history URL before hiding the menu clears its anchor.
    const historyUrl = contextMenuAnchorElement?.dataset.type === 'browser-history'
      ? contextMenuAnchorElement.getAttribute('href') : null;
    const itemId = contextMenuItemId;
    hideContextMenu();

    if (historyUrl) {
      await copyLinkToClipboard(historyUrl);
    } else if (itemId) {
      const item = await getBookmarkById(itemId);
      if (item && item.url) {
        await copyLinkToClipboard(item.url);
      }
    }
  });

  // Reveal a bookmark from search inside its parent folder.
  required('context-show-in-folder').addEventListener('click', async () => {
    const itemId = contextMenuItemId;
    hideContextMenu();

    if (!itemId || !isSearchMode) return;
    const item = await getBookmarkById(itemId);
    if (!item?.url || !item.parentId) return;

    exitSearchMode();
    await navigateToFolder(item.parentId, true, false, true, item.id);
  });

  // Edit
  required('context-edit').addEventListener('click', async () => {
    // Capture itemId before any async work, as hideContextMenu() clears it during event propagation
    const itemId = contextMenuItemId;
    hideContextMenu();

    if (itemId && !isSearchMode) {
      const item = await getBookmarkById(itemId);
      if (item && !item.url) {
        startInlineFolderRename(itemId);
      } else {
        startInlineBookmarkEdit(itemId);
      }
    }
  });

  // Export
  required('context-export').addEventListener('click', () => {
    // Capture itemId before hideContextMenu clears it
    const itemId = contextMenuItemId;
    const selectionSize = getSelectionSize();
    hideContextMenu();

    if (selectionSize > 1 && itemId && hasSelection(itemId)) {
      exportSelectedLinks();
    }
  });

  // Delete
  required('context-delete').addEventListener('click', async () => {
    // Capture the URL before hiding the menu clears its anchor.
    const historyUrl = contextMenuAnchorElement?.dataset.type === 'browser-history'
      ? contextMenuAnchorElement.getAttribute('href') : null;
    const itemId = contextMenuItemId;
    const selectionSize = getSelectionSize();
    const selectedIds = getSelectedIdsArray();
    hideContextMenu();

    if (historyUrl) {
      try {
        await deleteHistoryUrl(historyUrl);
        showNotification('Deleted from history');
      } catch (error) {
        console.error('Failed to delete history URL:', error);
        showNotification('Could not delete from history');
      }
      return;
    }

    if (selectionSize > 1 && itemId && hasSelection(itemId)) {
      openDeleteModalMultiple(selectedIds);
    } else if (itemId) {
      const item = await getBookmarkById(itemId);
      if (item && !item.url) {
        openDeleteModal(itemId);
      } else {
        await deleteItemFn(itemId);
      }
    }
  });

  // Create folder from selected links
  required('context-create-folder').addEventListener('click', async () => {
    hideContextMenu();
    await createFolderFromSelectedLinks();
  });

  required('context-change-icon').addEventListener('click', (e) => {
    e.stopPropagation();
    const itemId = contextMenuItemId;
    if (isSearchMode) {
      hideContextMenu();
      return;
    }
    const iconElement = getFolderIconAnchorElement(itemId ?? currentFolderId);
    const iconRect = iconElement ? iconElement.getBoundingClientRect() : (e.currentTarget as HTMLElement).getBoundingClientRect();
    hideContextMenu();

    if (itemId) {
      showFolderIconMenu(iconRect, itemId);
    }
  });

  if (folderIconMenu) {
    document.addEventListener('keydown', redirectFolderIconTypingToSearch, true);

    folderIconMenu!.addEventListener('input', (e) => {
      if (!targetElement(e.target)?.classList.contains('folder-icon-search')) return;
      renderFolderIconOptions((e.target as HTMLInputElement).value);
      if (folderIconMenuAnchorRect) positionFolderIconMenu(folderIconMenuAnchorRect);
    });

    folderIconMenu!.addEventListener('click', async (e) => {
      e.stopPropagation();
      const option = closest(e.target, '.folder-icon-option');
      if (!option || !folderIconMenuItemId) return;

      await applyFolderIconOption(option);
    });

    folderIconMenu!.addEventListener('pointerover', (e) => {
      const option = closest(e.target, '.folder-icon-option');
      previewFolderIconOption(option || folderIconMenu!.querySelector<HTMLElement>('.folder-icon-option.active'));
    });

    folderIconMenu!.addEventListener('pointerleave', () => {
      previewFolderIconOption(folderIconMenu!.querySelector<HTMLElement>('.folder-icon-option.active'));
    });

    folderIconMenu!.addEventListener('focusin', (e) => {
      const option = closest(e.target, '.folder-icon-option');
      previewFolderIconOption(option || folderIconMenu!.querySelector<HTMLElement>('.folder-icon-option.active'));
    });

    folderIconMenu!.addEventListener('keydown', async (e) => {
      if (!folderIconMenu!.classList.contains('active')) return;

      const handledKeys = ['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'Enter'];
      if (!handledKeys.includes(e.key)) return;

      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Enter') {
        const activeOption = folderIconMenu!.querySelector<HTMLElement>('.folder-icon-option.active');
        if (activeOption) await applyFolderIconOption(activeOption);
        return;
      }

      moveFolderIconKeyboardSelection(e.key);
    });
  }

  // Body context menu handlers
  required('body-context-open-all').addEventListener('click', () => {
    openAllLinksInFolder(currentFolderId);
    hideContextMenu();
  });

  required('body-context-add').addEventListener('click', () => {
    hideContextMenu();
    startInlineBookmarkCreate();
  });

  required('body-context-add-folder').addEventListener('click', () => {
    hideContextMenu();
    startInlineFolderCreate();
  });

  // Hide on click
  document.addEventListener('click', hideContextMenu);

  // Body context menu trigger
  document.body.addEventListener('contextmenu', (e) => {
    if (e.target === document.body ||
        targetElement(e.target)?.classList.contains('container') ||
        targetElement(e.target)?.classList.contains('list-view') ||
        targetElement(e.target)?.classList.contains('breadcrumb')) {
      e.preventDefault();
      showBodyContextMenu(e.clientX, e.clientY);
    }
  });
}

function redirectFolderIconTypingToSearch(e:KeyboardEvent) {
  if (!folderIconMenu?.classList.contains('active')) return;

  const searchInput = folderIconMenu!.querySelector<HTMLInputElement>('.folder-icon-search');
  if (!searchInput || e.target === searchInput) return;

  const hasModifier = e.metaKey || e.ctrlKey || e.altKey;
  const isPrintableCharacter = e.key.length === 1 && !hasModifier && !e.isComposing;
  if (!isPrintableCharacter && e.key !== 'Backspace') return;

  e.preventDefault();
  e.stopImmediatePropagation();
  searchInput.focus({ preventScroll: true });

  const selectionStart = searchInput.selectionStart ?? searchInput.value.length;
  const selectionEnd = searchInput.selectionEnd ?? selectionStart;

  if (isPrintableCharacter) {
    searchInput.setRangeText(e.key, selectionStart, selectionEnd, 'end');
  } else if (selectionStart !== selectionEnd) {
    searchInput.setRangeText('', selectionStart, selectionEnd, 'end');
  } else if (selectionStart > 0) {
    searchInput.setRangeText('', selectionStart - 1, selectionStart, 'end');
  }

  searchInput.dispatchEvent(new Event('input', { bubbles: true }));
}

async function createFolderFromSelectedLinks() {
  const parentId = currentFolderId;
  const selectedIds = getSelectedIdsArray();
  const selectedBookmarks:chrome.bookmarks.BookmarkTreeNode[] = [];

  for (const id of selectedIds) {
    const bookmark = await getBookmarkById(id);
    if (bookmark && bookmark.url) {
      selectedBookmarks.push(bookmark);
    }
  }

  if (selectedBookmarks.length === 0) {
    showNotification('Select at least one link');
    return;
  }

  // Save original item locations for undo
  const originalItemsData = selectedBookmarks.map(b => ({
    id: b.id,
    originalParentId: b.parentId!,
    originalIndex: b.index!
  }));

  const folderName = `${selectedBookmarks.length} links`;

  // Create the folder
  const newFolder = await createFolder(parentId, folderName);

  if (!newFolder) {
    showNotification('Failed to create folder');
    return;
  }

  let failed = false;
  try {
    for (const bookmark of selectedBookmarks) {
      if (!await moveBookmark(bookmark.id, { parentId: newFolder.id })) { failed = true; break; }
    }
  } finally {
    // Store actual progress even when a later move fails.
    await saveCreateFolderFromSelectedForUndo(newFolder.id, originalItemsData);
    if (currentFolderId === parentId) clearSelection();
    if (renderItemsCallback) await renderItemsCallback();
    if (renderBreadcrumbCallback) await renderBreadcrumbCallback();
  }
  if (failed) { showNotification('Could not move all items'); return; }
  if (currentFolderId === parentId) enterInlineFolderRename(newFolder, { undoEnabled: false });
  showNotification(`Created "${toastName(newFolder.title)}"`);
}

/**
 * The folders that Sync and Stop syncing in the menu act on: the clicked row,
 * or every selected row when several are selected. Only top-level folders
 * sync; Unsorted and read-only collections always stay synced.
 */
async function raindropMenuTargets(itemId: string) {
  const ids = getSelectionSize() > 1 && hasSelection(itemId) ? getSelectedIdsArray() : [itemId];
  const local: string[] = [];
  const synced: string[] = [];
  if (isSearchMode || !isRaindropConnected()) return { local, synced };
  for (const id of ids) {
    const item = await getBookmarkById(id);
    if (!item || item.url || item.parentId !== ROOT_FOLDER_ID) continue;
    if (!isRaindropFolder(id)) local.push(id);
    else if (!isPinnedFolder(id)) synced.push(id);
  }
  return { local, synced };
}

export async function showContextMenu(x:number, y:number, itemId:string, anchorElement:HTMLElement | null = null) {
  hideContextMenu();

  const isMultiSelect = getSelectionSize() > 1 && hasSelection(itemId);

  if (!hasSelection(itemId) && getSelectionSize() > 0) {
    clearSelection();
  }

  setContextMenuItemId(itemId);
  contextMenuAnchorElement = anchorElement;

  const isHistory = anchorElement?.dataset.type === 'browser-history';
  const item = isHistory ? null : await getBookmarkById(itemId);
  const isFolder = item && !item.url;

  const openAllBtn = required('context-open-all');
  const createFolderBtn = required('context-create-folder');
  const copyLinkBtn = required('context-copy-link');
  const showInFolderBtn = required('context-show-in-folder');
  const exportBtn = required('context-export');
  const editBtn = required('context-edit');
  const changeIconBtn = required('context-change-icon');
  const deleteBtn = required('context-delete');
  const raindropAddBtn = required('context-raindrop-add');
  const raindropRemoveBtn = required('context-raindrop-remove');
  // Sync shows when the clicked folder (or any selected one) is local, Stop
  // syncing when any is synced. A mixed selection shows both.
  const raindropTargets = isHistory ? { local: [], synced: [] } : await raindropMenuTargets(itemId);
  raindropAddBtn.style.display = raindropTargets.local.length ? 'flex' : 'none';
  raindropRemoveBtn.style.display = raindropTargets.synced.length ? 'flex' : 'none';
  // Any synced folder, nested ones too, once its collection exists in Raindrop.
  const raindropOpenBtn = required('context-raindrop-open');
  const singleFolder = Boolean(!isHistory && item && !item.url && !isMultiSelect);
  raindropOpenBtn.style.display = singleFolder && await raindropCollectionIdOf(itemId) !== undefined ? 'flex' : 'none';

  if (isHistory) {
    for (const button of contextMenu!.querySelectorAll<HTMLElement>('.context-menu-item')) {
      button.style.display = button === copyLinkBtn || button === deleteBtn ? 'flex' : 'none';
    }
  } else if (isMultiSelect) {
    const selectedIds = getSelectedIdsArray();
    let hasLinks = false;
    let linksOnly = true;

    for (const id of selectedIds) {
      const b = await getBookmarkById(id);
      if (b) {
        if (b.url) hasLinks = true;
        else linksOnly = false;
      }
    }
    linksOnly = hasLinks && linksOnly;

    openAllBtn.textContent = 'Open all';
    openAllBtn.style.display = hasLinks ? 'flex' : 'none';
    createFolderBtn.style.display = linksOnly ? 'flex' : 'none';
    copyLinkBtn.style.display = 'none';
    showInFolderBtn.style.display = 'none';
    exportBtn.textContent = 'Export';
    exportBtn.style.display = 'flex';
    editBtn.textContent = 'Edit';
    editBtn.style.display = 'none';
    changeIconBtn.style.display = 'none';
    deleteBtn.textContent = 'Delete';
    deleteBtn.style.display = 'flex';
  } else if (item && item.url) {
    // It's a link
    openAllBtn.style.display = 'none';
    createFolderBtn.style.display = 'none';
    copyLinkBtn.style.display = 'flex';
    showInFolderBtn.style.display = isSearchMode ? 'flex' : 'none';
    exportBtn.style.display = 'none';
    editBtn.textContent = 'Edit';
    editBtn.style.display = isSearchMode ? 'none' : 'flex';
    changeIconBtn.style.display = 'none';
    deleteBtn.style.display = 'flex';
  } else if (isFolder) {
    // It's a folder
    const children = await getBookmarks(itemId);
    const folderHasLinks = children.some(c => c.url);
    openAllBtn.style.display = folderHasLinks ? 'flex' : 'none';
    createFolderBtn.style.display = 'none';
    copyLinkBtn.style.display = 'none';
    showInFolderBtn.style.display = 'none';
    exportBtn.style.display = 'none';
    editBtn.textContent = 'Rename';
    // Unsorted (and read-only collections) stay as Raindrop has them.
    const pinned = isPinnedFolder(itemId);
    editBtn.style.display = isSearchMode || pinned ? 'none' : 'flex';
    changeIconBtn.style.display = isSearchMode || pinned ? 'none' : 'flex';
    deleteBtn.style.display = pinned ? 'none' : 'flex';
  } else {
    openAllBtn.style.display = 'none';
    createFolderBtn.style.display = 'none';
    copyLinkBtn.style.display = 'none';
    showInFolderBtn.style.display = 'none';
    exportBtn.style.display = 'none';
    editBtn.textContent = 'Edit';
    editBtn.style.display = 'flex';
    changeIconBtn.style.display = 'none';
    deleteBtn.style.display = 'flex';
  }

  updateMenuSeparators(contextMenu!);

  contextMenu!.style.left = `${x}px`;
  contextMenu!.style.top = `${y}px`;
  contextMenu!.classList.add('active');

  const rect = contextMenu!.getBoundingClientRect();
  if (rect.right > window.innerWidth) {
    contextMenu!.style.left = `${window.innerWidth - rect.width - 10}px`;
  }
  if (rect.bottom > window.innerHeight) {
    contextMenu!.style.top = `${window.innerHeight - rect.height - 10}px`;
  }
}

/**
 * Shows a line between two groups of a menu only when both groups have a
 * visible item, so no line sits at the top, at the bottom or next to another
 * line. Short menus (under 4 items) get no lines: they read fine as one list.
 */
const MENU_SEPARATOR_MIN_ITEMS = 4;
function updateMenuSeparators(menu:HTMLElement) {
  const children = Array.from(menu.children) as HTMLElement[];
  const isShownItem = (el:HTMLElement) => el.classList.contains('context-menu-item') && el.style.display !== 'none';
  const allowed = children.filter(isShownItem).length >= MENU_SEPARATOR_MIN_ITEMS;
  let pending:HTMLElement | null = null;
  let itemAbove = false;
  for (const el of children) {
    if (el.classList.contains('context-menu-separator')) {
      el.style.display = 'none';
      if (allowed && itemAbove) pending = el;
    } else if (isShownItem(el)) {
      if (pending) { pending.style.display = 'block'; pending = null; }
      itemAbove = true;
    }
  }
}

function getVisibleContextMenuItems(menu:HTMLElement) {
  return Array.from(menu?.querySelectorAll<HTMLElement>('.context-menu-item') || [])
    .filter(item => item.style.display !== 'none' && !(item as HTMLButtonElement).disabled);
}

function focusContextMenuItem(menu:HTMLElement, item:HTMLElement | undefined) {
  if (!item) return;
  getVisibleContextMenuItems(menu).forEach(menuItem => {
    menuItem.tabIndex = menuItem === item ? 0 : -1;
  });
  item.focus({ preventScroll: true });
}

function focusFirstContextMenuItem(menu:HTMLElement) {
  focusContextMenuItem(menu, getVisibleContextMenuItems(menu)[0]);
}

function handleContextMenuKeydown(e:KeyboardEvent) {
  const menu = e.currentTarget as HTMLElement;
  if (!menu.classList.contains('active')) return;

  // Keep menu keystrokes from reaching the list navigation underneath it.
  e.stopPropagation();

  if (e.key === 'Escape') {
    e.preventDefault();
    hideContextMenu();
    return;
  }

  if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
    const activeItem = closest(document.activeElement, '.context-menu-item');
    if (!activeItem || !menu.contains(activeItem)) return;
    e.preventDefault();
    activeItem.click();
    return;
  }

  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;

  const items = getVisibleContextMenuItems(menu);
  if (items.length === 0) return;

  e.preventDefault();
  const currentIndex = items.indexOf(document.activeElement as HTMLElement);
  const direction = e.key === 'ArrowDown' ? 1 : -1;
  const nextIndex = currentIndex < 0
    ? (direction > 0 ? 0 : items.length - 1)
    : (currentIndex + direction + items.length) % items.length;
  focusContextMenuItem(menu, items[nextIndex]);
}

export async function showContextMenuFromKeyboard() {
  const selectedItem = document.querySelector<HTMLElement>('.list-item.selected[data-item-id]');
  const focusedItem = document.querySelector<HTMLElement>(
    '.list-item.keyboard-focused[data-item-id], .browser-history-item.keyboard-focused'
  );
  const anchorElement = selectedItem || focusedItem;

  if (anchorElement) {
    const rect = anchorElement.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    await showContextMenu(x, y, anchorElement.dataset.itemId!, anchorElement);
    const menuRect = contextMenu!.getBoundingClientRect();
    const maxLeft = Math.max(10, window.innerWidth - menuRect.width - 10);
    const centeredLeft = Math.min(Math.max(10, x - menuRect.width / 2), maxLeft);
    contextMenu!.style.left = `${centeredLeft}px`;
    focusFirstContextMenuItem(contextMenu!);
    return;
  }

  const point = lastPointerPosition || {
    x: Math.round(window.innerWidth / 2),
    y: Math.round(window.innerHeight / 2)
  };
  await showBodyContextMenu(point.x, point.y);
  focusFirstContextMenuItem(bodyContextMenu!);
}

function updateVisibleFolderIcons(folderId:string, iconName:string) {
  document
    .querySelectorAll<HTMLElement>(`.list-item[data-item-id="${folderId}"][data-type="folder"] .list-item-icon`)
    .forEach(iconContainer => {
      iconContainer.innerHTML = getFolderIconSvg(iconName);
    });
}

function previewFolderIconOption(option:HTMLElement | null) {
  if (!option || !folderIconMenuItemId) return;
  updateVisibleFolderIcons(folderIconMenuItemId, option.dataset.iconName!);
}

async function applyFolderIconOption(option:HTMLElement | null) {
  if (!option || !folderIconMenuItemId) return;

  const folderId = folderIconMenuItemId;
  const iconName = option.dataset.iconName!;
  const saved = await setFolderIconName(folderId, iconName);
  if (saved) folderIconMenuOriginalIconName = iconName;
  hideContextMenu();

  if (saved) {
    updateVisibleFolderIcons(folderId, iconName);
    if (!isSearchMode && renderItemsCallback) renderItemsCallback();
    if (renderBreadcrumbCallback) renderBreadcrumbCallback();
  } else {
    showNotification('Could not change folder icon');
  }
}

function getFolderIconAnchorElement(folderId:string) {
  if (!folderId) return null;

  if (
    contextMenuAnchorElement &&
    contextMenuAnchorElement.dataset.itemId! === folderId &&
    contextMenuAnchorElement.dataset.type === 'folder'
  ) {
    return contextMenuAnchorElement.querySelector<HTMLElement>('.list-item-icon');
  }

  const folderIdString = String(folderId);
  const escapedFolderId = CSS.escape(folderIdString);
  return document.querySelector<HTMLElement>(
    `.list-item[data-item-id="${escapedFolderId}"][data-type="folder"] .list-item-icon`
  );
}

function positionFolderIconMenu(anchorRect:DOMRect) {
  const viewportMargin = 10;
  const anchorGap = 12;
  const tailWidth = 10;
  const minimumTailInset = 16;
  const anchorCenterX = anchorRect.left + anchorRect.width / 2;

  const menuRect = folderIconMenu!.getBoundingClientRect();
  const maxLeft = Math.max(viewportMargin, window.innerWidth - menuRect.width - viewportMargin);
  const left = Math.min(
    Math.max(anchorCenterX - menuRect.width / 2, viewportMargin),
    maxLeft
  );

  const belowTop = anchorRect.bottom + anchorGap;
  const aboveTop = anchorRect.top - menuRect.height - anchorGap;
  const hasRoomBelow = belowTop + menuRect.height <= window.innerHeight - viewportMargin;
  const isAbove = !hasRoomBelow;
  const maxTop = Math.max(viewportMargin, window.innerHeight - menuRect.height - viewportMargin);
  const top = isAbove
    ? Math.min(Math.max(aboveTop, viewportMargin), maxTop)
    : Math.min(Math.max(belowTop, viewportMargin), maxTop);
  const tailLeft = Math.min(
    Math.max(anchorCenterX - left - tailWidth / 2, minimumTailInset),
    menuRect.width - minimumTailInset
  );

  folderIconMenu!.classList.toggle('above', isAbove);
  folderIconMenu!.classList.toggle('below', !isAbove);
  folderIconMenu!.style.left = `${left}px`;
  folderIconMenu!.style.top = `${top}px`;
  folderIconMenu!.style.setProperty('--folder-icon-tail-left', `${tailLeft}px`);
}

let folderIconMenuVersion=0;
let folderIconMenuPending=false;
async function showFolderIconMenu(anchorRect:DOMRect, folderId:string) {
  const version=++folderIconMenuVersion;
  folderIconMenuPending=true;
  try { await loadFolderIconCatalog(); } catch(error) {
    if(version===folderIconMenuVersion) {
      console.error('Could not load folder icons:',error);
      showNotification('Could not load icons');
    }
    return;
  } finally {
    if(version===folderIconMenuVersion) folderIconMenuPending=false;
  }
  if(version!==folderIconMenuVersion || isSearchMode) return;
  if (!folderIconMenu) return;

  folderIconMenuItemId = folderId;
  folderIconMenuAnchorRect = anchorRect;
  folderIconMenuOriginalIconName = getFolderIconName(folderId);
  folderIconMenu!.innerHTML = `
    <div class="folder-icon-menu-content">
      <div class="folder-icon-search-container">
        <input class="folder-icon-search" type="search" placeholder="Search icons" aria-label="Search icons" autocomplete="off" spellcheck="false">
      </div>
      <div class="folder-icon-grid"></div>
    </div>
  `;
  renderFolderIconOptions('');

  folderIconMenu!.style.left = '0px';
  folderIconMenu!.style.top = '0px';
  folderIconMenu!.classList.add('active');
  positionFolderIconMenu(anchorRect);

  const searchInput = folderIconMenu!.querySelector<HTMLInputElement>('.folder-icon-search');
  if (searchInput) {
    searchInput.focus({ preventScroll: true });
  }
}

function renderFolderIconOptions(query:string) {
  if (!folderIconMenu || !folderIconMenuItemId) return;

  const grid = folderIconMenu!.querySelector<HTMLElement>('.folder-icon-grid');
  if (!grid) return;

  const currentIcon = getFolderIconName(folderIconMenuItemId);
  const normalizedQuery = query.trim().toLowerCase();
  const filteredIcons = normalizedQuery
    ? searchFolderIcons(normalizedQuery)
    : folderIconOptions;

  if (filteredIcons.length === 0) {
    grid.innerHTML = '<div class="folder-icon-empty">No icons</div>';
    if (folderIconMenuOriginalIconName) {
      updateVisibleFolderIcons(folderIconMenuItemId, folderIconMenuOriginalIconName);
    }
    return;
  }

  const activeIcon = folderIconOptions.includes(currentIcon) ? currentIcon : null;
  grid.innerHTML = filteredIcons.map(iconName => {
    const label = iconName.replace(/-/g, ' ');
    const isActive = iconName === activeIcon;
    return `
      <button
        class="folder-icon-option${isActive ? ' active' : ''}"
        type="button"
        data-icon-name="${iconName}"
        aria-selected="${isActive ? 'true' : 'false'}"
        aria-label="${escapeHtml(label)}"
        tabindex="${isActive ? '0' : '-1'}"
        title="${escapeHtml(label)}"
      >
        ${getFolderIconSvg(iconName)}
      </button>
    `;
  }).join('');

  ensureMenuHighlights(grid);

  const activeOption = grid.querySelector<HTMLElement>('.folder-icon-option.active');
  if (activeOption) {
    previewFolderIconOption(activeOption);
    showMenuHighlight(activeOption, 'focus');
  }
  else setActiveFolderIconOption(grid.querySelector<HTMLElement>('.folder-icon-option'));
}

function moveFolderIconKeyboardSelection(key:string) {
  if (!folderIconMenu) return;

  const options = Array.from(folderIconMenu!.querySelectorAll<HTMLElement>('.folder-icon-option'));
  if (options.length === 0) return;

  const focusedIndex = options.indexOf(document.activeElement as HTMLElement);
  const activeIndex = options.findIndex(option => option.classList.contains('active'));
  const currentIndex = focusedIndex >= 0 ? focusedIndex : Math.max(activeIndex, 0);

  let nextIndex = currentIndex;
  if (key === 'ArrowRight') nextIndex += 1;
  if (key === 'ArrowLeft') nextIndex -= 1;
  if (key === 'ArrowDown') nextIndex += FOLDER_ICON_GRID_COLUMNS;
  if (key === 'ArrowUp') nextIndex -= FOLDER_ICON_GRID_COLUMNS;

  nextIndex = Math.min(Math.max(nextIndex, 0), options.length - 1);
  setActiveFolderIconOption(options[nextIndex], true);
}

function setActiveFolderIconOption(option:HTMLElement | null | undefined, shouldFocus = false) {
  if (!option || !folderIconMenu) return;

  const previous = folderIconMenu!.querySelector<HTMLElement>('.folder-icon-option.active');
  if (previous !== option) {
    if (previous) {
      previous.classList.remove('active');
      previous.setAttribute('aria-selected', 'false');
      previous.tabIndex = -1;
    }
    option.classList.add('active');
    option.setAttribute('aria-selected', 'true');
    option.tabIndex = 0;
  }

  previewFolderIconOption(option);

  const scrollViewport = option.closest<HTMLElement>('.folder-icon-menu-content');
  const scrollDelta = scrollViewport ? getIconOptionScrollDelta(
    option.getBoundingClientRect(),
    scrollViewport.getBoundingClientRect()
  ) : 0;
  showMenuHighlight(option, 'focus', scrollDelta === 0);

  if (shouldFocus) {
    option.focus({ preventScroll: true });
  }

  if (scrollViewport && scrollDelta !== 0) scrollViewport.scrollTop += scrollDelta;
}

export async function showBodyContextMenu(x:number, y:number) {
  if (isSearchMode) return;
  hideContextMenu();

  const children = await getBookmarks(currentFolderId);
  const hasLinks = children.some(item => item.url);

  const openAllBtn = required('body-context-open-all');
  const openAllSeparator = required('body-context-open-all-separator');
  const showOpenAll = hasLinks;
  openAllBtn.style.display = showOpenAll ? 'flex' : 'none';
  openAllSeparator.style.display = showOpenAll ? 'block' : 'none';

  required('body-context-add').style.display = 'flex';

  bodyContextMenu!.style.left = `${x}px`;
  bodyContextMenu!.style.top = `${y}px`;
  bodyContextMenu!.classList.add('active');

  const rect = bodyContextMenu!.getBoundingClientRect();
  if (rect.right > window.innerWidth) {
    bodyContextMenu!.style.left = `${window.innerWidth - rect.width - 10}px`;
  }
  if (rect.bottom > window.innerHeight) {
    bodyContextMenu!.style.top = `${window.innerHeight - rect.height - 10}px`;
  }
}

/** The Raindrop menu (Sync now, Disconnect) opens above its More bar button. */
export function showRaindropMenu(anchor:HTMLElement, fromKeyboard:boolean) {
  hideContextMenu();
  if (!raindropMenu) return;
  const rect = anchor.getBoundingClientRect();
  raindropMenu.classList.add('active');
  const menuRect = raindropMenu.getBoundingClientRect();
  const left = Math.min(Math.max(8, rect.left + rect.width / 2 - menuRect.width / 2), window.innerWidth - menuRect.width - 8);
  raindropMenu.style.left = `${left}px`;
  raindropMenu.style.top = `${Math.max(8, rect.top - menuRect.height - 8)}px`;
  if (fromKeyboard) focusFirstContextMenuItem(raindropMenu);
}

export function hideContextMenu() {
  folderIconMenuVersion++;
  folderIconMenuPending=false;
  const focusedMenuItem = closest(document.activeElement, '.context-menu-item');
  if (focusedMenuItem) focusedMenuItem.blur();

  if (contextMenu) {
    resetMenuHighlights(contextMenu);
    contextMenu!.classList.remove('active');
    contextMenu!.querySelectorAll<HTMLElement>('.context-menu-item').forEach(item => { item.tabIndex = -1; });
    setContextMenuItemId(null);
    contextMenuAnchorElement = null;
  }
  if (bodyContextMenu) {
    resetMenuHighlights(bodyContextMenu);
    bodyContextMenu!.classList.remove('active');
    bodyContextMenu!.querySelectorAll<HTMLElement>('.context-menu-item').forEach(item => { item.tabIndex = -1; });
  }
  if (raindropMenu) {
    resetMenuHighlights(raindropMenu);
    raindropMenu.classList.remove('active');
    raindropMenu.querySelectorAll<HTMLElement>('.context-menu-item').forEach(item => { item.tabIndex = -1; });
  }
  if (folderIconMenu) {
    resetMenuHighlights(folderIconMenu);
    if (
      folderIconMenu!.classList.contains('active') &&
      folderIconMenuItemId &&
      folderIconMenuOriginalIconName
    ) {
      updateVisibleFolderIcons(folderIconMenuItemId, folderIconMenuOriginalIconName);
    }
    folderIconMenu!.classList.remove('active');
    folderIconMenu!.classList.remove('above', 'below');
    folderIconMenuItemId = null;
    folderIconMenuAnchorRect = null;
    folderIconMenuOriginalIconName = null;
  }
}

export function isContextMenuActive() {
  return Boolean(
    folderIconMenuPending ||
    contextMenu?.classList.contains('active') ||
    bodyContextMenu?.classList.contains('active') ||
    raindropMenu?.classList.contains('active') ||
    folderIconMenu?.classList.contains('active')
  );
}

// ============================================
// MULTI-SELECT
// ============================================

const SELECTION_JOIN_CLASSES = ['selection-first', 'selection-middle', 'selection-last', 'selection-single'] as const;

// Consecutive selected rows in one section join into one shape: first, middle(s),
// last; a lone selected row is "single".
// Speed: runs on every selection change. It used to strip and re-add the classes
// on every row (40,000 class writes in a 10,000-row folder); now it works out the
// wanted class per row and writes only where it differs.
export function updateSelectionStyling() {
  const rows = Array.from(document.querySelectorAll<HTMLElement>('.list-section .list-item'));
  const selected = rows.map(row => row.classList.contains('selected'));
  const sections = new Map<number, Element | null>();
  const sectionOf = (index: number) => {
    if (!sections.has(index)) sections.set(index, rows[index].closest('.list-section'));
    return sections.get(index);
  };
  const joins = (a: number, b: number) =>
    b >= 0 && b < rows.length && selected[a] && selected[b] && sectionOf(a) === sectionOf(b);

  rows.forEach((row, index) => {
    let wanted = '';
    if (selected[index]) {
      const withPrevious = joins(index, index - 1);
      const withNext = joins(index, index + 1);
      wanted = withPrevious && withNext ? 'selection-middle'
        : withPrevious ? 'selection-last'
        : withNext ? 'selection-first'
        : 'selection-single';
    }
    for (const name of SELECTION_JOIN_CLASSES) {
      const shouldHave = name === wanted;
      if (row.classList.contains(name) !== shouldHave) row.classList.toggle(name, shouldHave);
    }
  });
}

export function clearSelection() {
  clearSelectionState();
  document.querySelectorAll<HTMLElement>('.list-item.selected').forEach(el => {
    el.classList.remove('selected', 'selection-first', 'selection-middle', 'selection-last', 'selection-single');
  });
}

export function toggleItemSelection(itemId:string, element:HTMLElement) {
  if (hasSelection(itemId)) {
    removeFromSelection(itemId);
    element.classList.remove('selected');
  } else {
    addToSelection(itemId);
    element.classList.add('selected');
  }
  updateSelectionStyling();
}

export function setItemSelection(itemIds:string[]) {
  const ids = new Set(itemIds);
  clearSelectionState();
  document.querySelectorAll<HTMLElement>('.list-item[data-item-id]').forEach(element => {
    const isSelected = ids.has(element.dataset.itemId!);
    element.classList.toggle('selected', isSelected);
    if (isSelected) addToSelection(element.dataset.itemId!);
  });
  updateSelectionStyling();
}

export function reorderSelectedForKeyboard(items:chrome.bookmarks.BookmarkTreeNode[], selectedIds:string[], direction:number) {
  // Pinned folders never move; synced folders reorder only among themselves.
  const selected = new Set(selectedIds.filter(id => !isPinnedFolder(id)));
  const reordered = [...items];
  const itemTypes = ['synced', 'folder', 'link'];
  const typeOf = (item:chrome.bookmarks.BookmarkTreeNode) =>
    item.url ? 'link' : isPinnedFolder(item.id) ? 'pinned' : isRaindropFolder(item.id) ? 'synced' : 'folder';

  for (const type of itemTypes) {
    const positions:number[] = [];
    const typedItems:chrome.bookmarks.BookmarkTreeNode[] = [];

    reordered.forEach((item, index) => {
      const itemType = typeOf(item);
      if (itemType === type) {
        positions.push(index);
        typedItems.push(item);
      }
    });

    if (direction < 0) {
      for (let index = 1; index < typedItems.length; index++) {
        if (selected.has(typedItems[index].id) && !selected.has(typedItems[index - 1].id)) {
          [typedItems[index - 1], typedItems[index]] = [typedItems[index], typedItems[index - 1]];
        }
      }
    } else {
      for (let index = typedItems.length - 2; index >= 0; index--) {
        if (selected.has(typedItems[index].id) && !selected.has(typedItems[index + 1].id)) {
          [typedItems[index], typedItems[index + 1]] = [typedItems[index + 1], typedItems[index]];
        }
      }
    }

    positions.forEach((position, index) => {
      reordered[position] = typedItems[index];
    });
  }

  return reordered;
}

export async function moveFocusedItems(direction:number, focusedIds:string[], beforeAnimation?:()=>void) {
  if (isSearchMode || !focusedIds?.length || keyboardReorderActive) return false;
  keyboardReorderActive = true;
  const folderId = currentFolderId;
  try {
    const bookmarks = await getBookmarks(folderId);
    if (currentFolderId !== folderId || isSearchMode) return false;
    const reordered = reorderSelectedForKeyboard(bookmarks, focusedIds, direction);
    if (reordered.every((item,index)=>item.id===bookmarks[index].id)) return false;
    const previousPositions = new Map<string | undefined,DOMRect>();
    itemsGrid.querySelectorAll<HTMLElement>('.list-item[data-item-id]').forEach(element=>{
      element.getAnimations().forEach(animation=>animation.cancel());
      previousPositions.set(element.dataset.itemId,element.getBoundingClientRect());
    });
    await saveMoveForUndo(bookmarks.map(item=>item.id));
    const currentOrder = bookmarks.map(item=>item.id);
    for (let index=0;index<reordered.length;index++) {
      const id=reordered[index].id;
      // Speed: skip rows already in place without searching the whole list.
      if(currentOrder[index]===id) continue;
      const oldIndex=currentOrder.indexOf(id);
      if(!await moveBookmark(id,{parentId:folderId,index})) throw new Error('Bookmark move failed');
      currentOrder.splice(oldIndex,1);currentOrder.splice(index,0,id);
    }
    if(currentFolderId!==folderId || isSearchMode) return false;
    if(renderItemsCallback) await renderItemsCallback();
    itemsGrid.querySelectorAll<HTMLElement>('.list-item[data-item-id]').forEach(element=>{
      if(hasSelection(element.dataset.itemId!)) element.classList.add('selected');
    });
    updateSelectionStyling();
    // Measure the focused row at its new layout position before FLIP transforms
    // temporarily place it back at the old position for the movement animation.
    beforeAnimation?.();
    if(!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      itemsGrid.querySelectorAll<HTMLElement>('.list-item[data-item-id]').forEach(element=>{
        const previous=previousPositions.get(element.dataset.itemId);if(!previous)return;
        const deltaY=previous.top-element.getBoundingClientRect().top;if(!deltaY)return;
        element.animate([{transform:`translateY(${deltaY}px)`},{transform:'translateY(0)'}],{duration:160,easing:'cubic-bezier(.2,.8,.2,1)'});
      });
    }
    return true;
  } catch(error) {
    console.error('Error moving selected items:',error);
    showNotification('Could not move all items');
    if(renderItemsCallback) await renderItemsCallback();
    if(currentFolderId===folderId && !isSearchMode) beforeAnimation?.();
    return false;
  } finally {
    if(renderBreadcrumbCallback) await renderBreadcrumbCallback();
    keyboardReorderActive=false;
  }
}

export function isKeyboardReorderActive() {
  return keyboardReorderActive;
}

export function selectItem(itemId:string, element:HTMLElement) {
  addToSelection(itemId);
  element.classList.add('selected');
}

export function deselectItem(itemId:string, element:HTMLElement) {
  removeFromSelection(itemId);
  element.classList.remove('selected');
}

export async function selectAllItems() {
  const bookmarks = await getBookmarks(currentFolderId);

  if (bookmarks.length === 0) return;

  clearSelection();

  bookmarks.forEach(item => {
    addToSelection(item.id);
  });

  document.querySelectorAll<HTMLElement>('.list-item[data-type="link"], .list-item[data-type="folder"]').forEach(el => {
    const itemId = el.dataset.itemId!;
    if (hasSelection(itemId)) {
      el.classList.add('selected');
    }
  });

  updateSelectionStyling();
}

// Box selection
export function elementIntersectsBox(element:HTMLElement, box:{startX:number;startY:number;currentX:number;currentY:number}) {
  const rect = element.getBoundingClientRect();
  const boxLeft = Math.min(box.startX, box.currentX);
  const boxRight = Math.max(box.startX, box.currentX);
  const boxTop = Math.min(box.startY, box.currentY);
  const boxBottom = Math.max(box.startY, box.currentY);

  return !(rect.right < boxLeft ||
           rect.left > boxRight ||
           rect.bottom < boxTop ||
           rect.top > boxBottom);
}

let boxSelectionToken = 0;
export async function startBoxSelection(e:MouseEvent) {
  const token = ++boxSelectionToken;
  if (isSearchMode || e.button !== 0) return;
  if (closest(e.target, '.list-item') ||
      closest(e.target, '.context-menu') ||
      closest(e.target, '.modal-overlay') ||
      closest(e.target, '.breadcrumb') ||
      closest(e.target, '.search-bar') ||
      closest(e.target, '.empty-state')) {
    return;
  }

  // Only blank-space selection needs bookmark data; ordinary row/menu clicks do not.
  const totalBookmarks = await getTotalBookmarkCount();
  const bookmarks = await getBookmarks(currentFolderId);
  const hasAnyItems = totalBookmarks > 0 || bookmarks.length > 0;
  if (!hasAnyItems || token !== boxSelectionToken) return;

  setIsBoxSelecting(true);
  setSelectionBox({
    startX: e.clientX,
    startY: e.clientY,
    currentX: e.clientX,
    currentY: e.clientY
  });

  const element = document.createElement('div');
  element.className = 'selection-box';
  element.style.left = `${e.clientX}px`;
  element.style.top = `${e.clientY}px`;
  element.style.width = '0px';
  element.style.height = '0px';
  document.body.appendChild(element);
  setSelectionBoxElement(element);

  if (!e.shiftKey) {
    clearSelection();
  }
}

export function updateBoxSelection(e:MouseEvent) {
  if (!isBoxSelecting || !selectionBoxElement) return;

  const newBox = {
    ...selectionBox,
    currentX: e.clientX,
    currentY: e.clientY
  };
  setSelectionBox(newBox);

  const left = Math.min(newBox.startX, newBox.currentX);
  const top = Math.min(newBox.startY, newBox.currentY);
  const width = Math.abs(newBox.currentX - newBox.startX);
  const height = Math.abs(newBox.currentY - newBox.startY);

  const selectableElements = [...document.querySelectorAll<HTMLElement>('.list-item[data-type="link"], .list-item[data-type="folder"]')];
  // Read row bounds together, before selection classes invalidate styles.
  const intersections = selectableElements.map(el => elementIntersectsBox(el, newBox));
  selectionBoxElement.style.left = `${left}px`;
  selectionBoxElement.style.top = `${top}px`;
  selectionBoxElement.style.width = `${width}px`;
  selectionBoxElement.style.height = `${height}px`;

  selectableElements.forEach((el, index) => {
    const itemId = el.dataset.itemId!;
    if (intersections[index]) {
      selectItem(itemId, el);
    } else if (!e.shiftKey) {
      deselectItem(itemId, el);
    }
  });

  updateSelectionStyling();
}

export function endBoxSelection(_e:MouseEvent) {
  boxSelectionToken++;
  if (!isBoxSelecting) return;

  setIsBoxSelecting(false);

  if (selectionBoxElement) {
    selectionBoxElement.remove();
    setSelectionBoxElement(null);
  }

  updateSelectionStyling();
}

export function initMultiSelect() {
  document.addEventListener('mousedown', startBoxSelection);
  document.addEventListener('mousemove', updateBoxSelection);
  document.addEventListener('mouseup', endBoxSelection);
  window.addEventListener('pagehide', () => { boxSelectionToken++; selectionBoxElement?.remove(); setIsBoxSelecting(false); cleanupDragState(); });
  window.addEventListener('blur', () => { boxSelectionToken++; selectionBoxElement?.remove(); setIsBoxSelecting(false); });
}

// ============================================
// OPEN ALL LINKS
// ============================================

export async function openAllLinksInFolder(folderId:string) {
  let folderTitle = folderId === ROOT_FOLDER_ID ? 'Bookmarks' : 'Home';
  if (folderId !== ROOT_FOLDER_ID) {
    const folder = await getBookmarkById(folderId);
    if (folder) {
      folderTitle = folder.title || 'Untitled';
    }
  }

  const children = await getBookmarks(folderId);
  const directLinks = children.filter(item => item.url);

  if (directLinks.length === 0) return;

  const tabIds = [];
  for (const link of directLinks) {
    if (link.url) {
      try {
        const tab = await chrome.tabs.create({ url: link.url, active: false });
        if (tab.id !== undefined) tabIds.push(tab.id);
      } catch (error) {
        console.error('Error creating tab:', error);
      }
    }
  }

  if (tabIds.length > 0) {
    try {
      const groupId = await chrome.tabs.group({ tabIds: tabIds as [number,...number[]] });
      await new Promise(resolve => setTimeout(resolve, 100));
      await chrome.tabGroups.update(groupId, {
        title: folderTitle,
        collapsed: false
      });
    } catch (error) {
      console.error('Error creating tab group:', error);
    }
  }
}

export async function openSelectedLinks() {
  const selectedIds = getSelectedIdsArray();
  const selectedLinks = [];

  for (const id of selectedIds) {
    const bookmark = await getBookmarkById(id);
    if (bookmark && bookmark.url) {
      selectedLinks.push(bookmark);
    }
  }

  if (selectedLinks.length === 0) return;

  const tabIds = [];
  for (const link of selectedLinks) {
    if (link.url) {
      try {
        const tab = await chrome.tabs.create({ url: link.url, active: false });
        if (tab.id !== undefined) tabIds.push(tab.id);
      } catch (error) {
        console.error('Error creating tab:', error);
      }
    }
  }

  if (tabIds.length > 0) {
    try {
      const groupId = await chrome.tabs.group({ tabIds: tabIds as [number,...number[]] });
      await new Promise(resolve => setTimeout(resolve, 100));
      await chrome.tabGroups.update(groupId, {
        title: `${selectedLinks.length} links`,
        collapsed: false
      });
    } catch (error) {
      console.error('Error creating tab group:', error);
    }
  }

  clearSelection();
}

// ============================================
// EXPORT SELECTED
// ============================================

export function exportSelectedLinks() {
  // Will be implemented with import/export module
  const event = new CustomEvent('exportSelected');
  document.dispatchEvent(event);
}

// ============================================
// DRAG AND DROP
// Native drag transport with a live preview and an animated insertion slot.
// ============================================

let dragSession: DragSession | null = null;
let restoreDragHover: (() => void) | null = null;
const MULTI_SELECTION_LANDING_COLOR =
  'color-mix(in srgb, var(--bg-primary) 52.4%, var(--bg-secondary) 47.6%)';

function getMultiDragIconSvg(types:Set<string | undefined>) {
  if (types.has('folder')) return getFolderIconSvg();
  return getIconSvg('bookmark', {
    className: 'bookmark-placeholder',
    width: 24,
    height: 24,
    fill: 'var(--text-secondary)'
  });
}

function getMultiDragTitle(sources:HTMLElement[]) {
  const folderCount = sources.filter(row => row.dataset.type === 'folder').length;
  const bookmarkCount = sources.length - folderCount;
  const folders = `${folderCount} ${folderCount === 1 ? 'folder' : 'folders'}`;
  const bookmarks = `${bookmarkCount} ${bookmarkCount === 1 ? 'bookmark' : 'bookmarks'}`;
  if (folderCount && bookmarkCount) return `${folders} and ${bookmarks}`;
  return folderCount ? folders : bookmarks;
}

function resetDragHover() {
  restoreDragHover?.();
  // Chromium can retain :hover on the row it last hit during native dragging.
  // A real pointer movement refreshes that hit test; until then use default fill.
  document.body.classList.add('drag-hover-reset');
  restoreDragHover = () => {
    document.body.classList.remove('drag-hover-reset');
    document.removeEventListener('pointermove', restoreDragHover!);
    restoreDragHover = null;
  };
  document.addEventListener('pointermove', restoreDragHover);
}


function cancelPendingReorder(session:DragSession) {
  if (session.reorderTimer) clearTimeout(session.reorderTimer);
  session.reorderTimer = null;
  session.reorderCandidate = null;
}

function clearDragTarget() {
  const session = dragSession;
  if (!session) return;
  cancelPendingReorder(session);
  if (session.timer) clearTimeout(session.timer);
  session.timer = null;
  session.candidate = null;
  session.target?.classList.remove('folder-drop-target', 'breadcrumb-drop-target');
  session.target = null;
  session.mode = null;
  if (!session.nesting) session.preview.classList.remove('is-compact');
  setDropPosition(null);
  setDropTargetElement(null);
}

export function cleanupDragState() {
  const session = dragSession;
  if (session) {
    clearDragTarget();
    if (session.frame !== null) cancelAnimationFrame(session.frame);
    session.controller.abort();
    session.preview.remove();
    session.ghost.remove();
    session.slot.remove();
    session.landingSlot?.remove();
    for (const row of session.rows) {
      row.classList.remove('dragging', 'drag-source');
      row.getAnimations().forEach(animation => animation.cancel());
    }
    dragSession = null;
    resetDragHover();
  }
  document.body.classList.remove('is-dragging', 'is-drag-settling');
  setIsDragging(false);
  setDraggedElement(null);
  setDraggedItemType(null);
  setDraggedItemIds([]);
  setDropPosition(null);
  setDropTargetElement(null);
}

// Keep the floating row alive until both the landing and the data update finish.
function animateDragLanding(session:DragSession, destination:DOMRect, fade = false) {
  const { preview } = session;
  if (!fade) {
    // The renderer replaces the list during landing. Keep an independent
    // background at the destination until the floating row is handed off.
    if (!session.landingSlot) {
      session.landingSlot = document.createElement('div');
      session.landingSlot.className = 'drag-placeholder';
      session.landingSlot.setAttribute('aria-hidden', 'true');
      document.body.appendChild(session.landingSlot);
    }
    Object.assign(session.landingSlot.style, {
      position: 'fixed', pointerEvents: 'none', zIndex: '9999',
      left: `${destination.left}px`, top: `${destination.top}px`,
      width: `${destination.width}px`, height: `${destination.height}px`
    });
  }
  const from = preview.getBoundingClientRect();
  preview.style.visibility = '';
  preview.style.transition = 'none';
  preview.classList.remove('is-compact');
  Object.assign(preview.style, {
    left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`,
    height: `${from.height}px`, translate: 'none', transform: 'none'
  });
  const animateSelection = session.retainSelection && !fade;
  const landingSelectionColor = session.ids.length > 1
    ? MULTI_SELECTION_LANDING_COLOR
    : 'var(--bg-secondary)';
  const animation = preview.animate([
    { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`,
      height: `${from.height}px`, opacity: 1,
      ...(animateSelection ? { backgroundColor: 'var(--bg-primary)' } : {}) },
    { left: `${destination.left}px`, top: `${destination.top}px`,
      width: `${destination.width}px`, height: `${destination.height}px`,
      opacity: fade ? 0 : 1,
      ...(animateSelection ? { backgroundColor: landingSelectionColor } : {}) }
  ], {
    duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 200,
    easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards'
  });
  return animation.finished.then(() => {
    if (animateSelection) preview.style.backgroundColor = landingSelectionColor;
  }).catch(() => {});
}

async function expandRenderedRows(session:DragSession, rows:HTMLElement[]) {
  rows.forEach(row => { row.style.visibility = ''; });
  session.preview.style.visibility = 'hidden';
  if (rows.length < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const parent = rows[0].parentNode;
  if (!parent || rows.some(row => row.parentNode !== parent)) return;

  const rowHeight = rows[0].getBoundingClientRect().height;
  const expandedHeight = rows.reduce((height, row) => (
    height + row.getBoundingClientRect().height
  ), 0);
  const wrapper = document.createElement('div');
  wrapper.className = 'multi-drop-expansion';
  wrapper.style.height = `${rowHeight}px`;
  const originalNextSiblings = rows.map(row => row.nextSibling);
  parent.insertBefore(wrapper, rows[0]);
  rows.forEach(row => wrapper.appendChild(row));

  // The fixed landing background has completed its handoff. Leaving it above
  // the list would cover the real rows while their stack opens.
  session.landingSlot?.remove();
  session.landingSlot = null;

  const originalStyles = rows.map(row => ({
    position: row.style.position,
    zIndex: row.style.zIndex,
    backgroundColor: row.style.backgroundColor
  }));
  rows.forEach((row, index) => {
    row.style.position = 'relative';
    row.style.zIndex = String(rows.length - index);
    row.style.backgroundColor = session.retainSelection
      ? MULTI_SELECTION_LANDING_COLOR
      : 'var(--bg-primary)';
  });

  const heightAnimation = wrapper.animate([
    { height: `${rowHeight}px` },
    { height: `${expandedHeight}px` }
  ], {
    duration: 220,
    easing: 'cubic-bezier(0.77, 0, 0.175, 1)',
    fill: 'forwards'
  }).finished.catch(() => {});
  let precedingHeight = 0;
  const rowAnimations = rows.map((row, index) => {
    const offset = precedingHeight;
    precedingHeight += row.getBoundingClientRect().height;
    if (index === 0) return Promise.resolve();
    return row.animate([
      { transform: `translateY(-${offset}px)` },
      { transform: 'translateY(0)' }
    ], {
      duration: 220,
      easing: 'cubic-bezier(0.77, 0, 0.175, 1)'
    }).finished.catch(() => {});
  });
  const colorAnimations = session.retainSelection ? rows.map(row => row.animate([
    { backgroundColor: MULTI_SELECTION_LANDING_COLOR },
    { backgroundColor: 'var(--bg-secondary)' }
  ], {
    duration: 220,
    easing: 'linear'
  }).finished.catch(() => {})) : [];
  await Promise.all([heightAnimation, ...rowAnimations, ...colorAnimations]);

  rows.forEach((row, index) => {
    Object.assign(row.style, originalStyles[index]);
  });

  // Restore each row before its original next sibling. Backwards order also
  // handles adjacent rows and renderer anchors without reversing the group.
  for (let i = rows.length - 1; i >= 0; i--) {
    const next = originalNextSiblings[i];
    parent.insertBefore(rows[i], next?.parentNode === parent ? next : wrapper);
  }
  wrapper.remove();
}

function beginDragSettlement(session:DragSession) {
  session.settling = true;
  cancelPendingReorder(session);
  document.body.classList.add('is-drag-settling');
  if (session.timer) clearTimeout(session.timer);
  if (session.frame !== null) cancelAnimationFrame(session.frame);
  session.controller.abort();
  document.body.classList.remove('is-dragging');
}

async function returnDraggedItem() {
  const session = dragSession;
  if (!session || session.settling) return;
  beginDragSettlement(session);
  await landBack(session);
}

/** Flies the dragged rows back to where they started (the session is already settling). */
async function landBack(session:DragSession) {
  // Restore layout under the preview, without showing a second copy of the item.
  session.slot.remove();
  session.sources.forEach(row => {
    row.classList.remove('drag-source');
    row.style.visibility = 'hidden';
  });
  // A returning group lands at the top of its original block, matching the
  // insertion-slot handoff used by a successful multi-row drop.
  const destination = session.sources.length > 1
    ? session.sources[0]
    : session.sources.find(row => row.dataset.itemId! === session.primaryId);
  try {
    if (destination?.isConnected) await animateDragLanding(session, destination.getBoundingClientRect());
    if (session.sources.length > 1) await expandRenderedRows(session, session.sources);
  } finally {
    session.sources.forEach(row => { row.style.visibility = ''; });
    if (dragSession === session) cleanupDragState();
  }
}

function moveSlot(target:HTMLElement, after = false) {
  const session = dragSession;
  if (!session) return;
  const reference = after ? target.nextSibling : target;
  if (reference === session.slot || (session.slot.parentNode === target.parentNode && session.slot.nextSibling === reference)) return;
  const rows = session.rows.filter(row => !row.classList.contains('drag-source'));
  const positions = rows.map(row => row.getBoundingClientRect().top);
  rows.forEach(row => row.getAnimations().forEach(animation => animation.cancel()));
  target.parentNode!.insertBefore(session.slot, reference);
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    // Finish all layout reads before starting animations. Interleaving these
    // forces the browser to recalculate styles for every following row.
    const destinations = rows.map(row => row.getBoundingClientRect().top);
    rows.forEach((row, index) => {
      const delta = positions[index] - destinations[index];
      if (delta) row.animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], {
        duration: 160, easing: 'cubic-bezier(.2,.8,.2,1)'
      });
    });
  }
}

function showDropIndicator(target:HTMLElement, position:DropMode) {
  if (!dragSession) return;
  dragSession.nesting = false;
  clearDragTarget();
  if (target === dragSession.slot) {
    target = dragSession.slotTarget!;
    position = dragSession.slotPosition ?? null;
    if (!target) return;
  }
  dragSession.target = target;
  dragSession.mode = position;
  dragSession.slotTarget = target;
  dragSession.slotPosition = position;
  moveSlot(target, position === 'after');
  setDropPosition(position);
  setDropTargetElement(target);
}

function requestDropIndicator(target:HTMLElement, position:DropMode) {
  const session = dragSession;
  if (!session) return;
  if (!session.nesting) {
    showDropIndicator(target, position);
    return;
  }
  if (session.reorderCandidate?.target === target && session.reorderCandidate.position === position) return;
  cancelPendingReorder(session);
  session.reorderCandidate = { target, position };
  // Preserve the nesting preview until the pointer dwells in an insertion zone.
  session.reorderTimer = setTimeout(() => {
    if (dragSession === session && !session.settling && target.isConnected) {
      showDropIndicator(target, position);
    }
  }, 300);
}

function positionPreview(e:DragEvent) {
  const session = dragSession;
  if (!session) return;
  // Translation moves only the preview, without invalidating list layout.
  // Keep it separate from the compact state's animated transform.
  session.preview.style.translate = `${e.clientX - session.offsetX}px ${e.clientY - session.offsetY}px`;
}

function selectFolderTarget(target:HTMLElement, breadcrumbTarget = false) {
  const session = dragSession;
  if (!session) return;
  cancelPendingReorder(session);
  if (session.target === target && session.mode === 'inside' || session.candidate === target) return;
  clearDragTarget();
  session.candidate = target;
  const activate = () => {
    session.target = target;
    session.mode = 'inside';
    session.nesting = true;
    target.classList.add(breadcrumbTarget ? 'breadcrumb-drop-target' : 'folder-drop-target');
    session.preview.classList.add('is-compact');
  };
  // Links cannot contain the destination folder, so no dwell or ancestry lookup
  // is needed before showing the drop-into-folder state.
  if (draggedItemType === 'link') {
    activate();
    return;
  }
  const folderId = breadcrumbTarget ? target.dataset.folderId! : target.dataset.itemId!;
  const validateAndActivate = async () => {
    try {
      for (const id of session.ids) {
        if (await isFolderOrDescendant(id, folderId)) return;
      }
      if (dragSession !== session || session.settling || session.candidate !== target || !target.isConnected) return;
      activate();
    } catch (error) {
      if (dragSession === session) clearDragTarget();
      console.error('Cannot validate drag target:', error);
    }
  };
  if (session.nesting) {
    // Keep the compact preview while validating the next folder, without
    // restarting the dwell timer. The drop handler still rechecks ancestry.
    void validateAndActivate();
  } else {
    session.timer = setTimeout(validateAndActivate, breadcrumbTarget ? 100 : 300);
  }
}

export function handleDragStart(this:HTMLElement, e:DragEvent) {
  if (dragSession?.settling || closest(e.target, '.item-actions')) { e.preventDefault(); return; }
  cleanupDragState();
  const rows = [...itemsGrid.querySelectorAll<HTMLElement>('.list-item.draggable')];
  const id = this.dataset.itemId!;
  const retainSelection = hasSelection(id);
  // Pinned rows (Raindrop's Unsorted) never move, even inside a multi-row drag.
  const ids = (hasSelection(id) && getSelectionSize() > 1 ? getSelectedIdsArray() : [id]).filter(item => !isPinnedFolder(item));
  if (!ids.length) { e.preventDefault(); return; }
  const sources = rows.filter(row => ids.includes(row.dataset.itemId!));
  const types = new Set(sources.map(row => row.dataset.type));
  if (!hasSelection(id)) clearSelection();
  setDraggedElement(this);
  setDraggedItemIds(ids);
  setDraggedItemType(types.size > 1 ? 'mixed' : this.dataset.type!);
  setIsDragging(true);
  document.body.classList.add('is-dragging');
  const rect = this.getBoundingClientRect();
  const preview = document.createElement('div');
  preview.className = 'drag-preview';
  preview.style.width = `${rect.width}px`;
  preview.style.height = `${rect.height}px`;
  const icon = this.querySelector<HTMLElement>('.list-item-icon');
  if (icon) {
    const previewIcon = icon.cloneNode(ids.length === 1) as HTMLElement;
    if (ids.length > 1) previewIcon.innerHTML = getMultiDragIconSvg(types);
    preview.appendChild(previewIcon);
  }
  const title = document.createElement('span');
  title.className = 'drag-preview-title';
  title.textContent = this.querySelector<HTMLElement>('.list-item-title')?.textContent || '';
  preview.appendChild(title);
  if (ids.length > 1) title.textContent = getMultiDragTitle(sources);
  const count = document.createElement('span');
  count.className = 'drag-preview-count';
  count.textContent = String(ids.length);
  preview.appendChild(count);
  preview.classList.toggle('is-multiple', ids.length > 1);
  document.body.appendChild(preview);
  const ghost = document.createElement('canvas');
  ghost.width = ghost.height = 1;
  ghost.className = 'drag-native-ghost';
  document.body.appendChild(ghost);
  // DataTransfer is writable only during the synchronous dragstart event.
  e.dataTransfer!.effectAllowed = 'move';
  e.dataTransfer!.setData('application/json', JSON.stringify(ids));
  e.dataTransfer!.setDragImage(ghost, 0, 0);
  const slot = document.createElement('div');
  slot.className = 'drag-placeholder';
  slot.style.height = `${rect.height}px`;
  slot.setAttribute('aria-hidden', 'true');
  const controller = new AbortController();
  dragSession = { rows, ids, sources, preview, ghost, slot, controller, primaryId: id,
    retainSelection,
    offsetX: Math.min(e.clientX - rect.left, rect.width - 24), offsetY: e.clientY - rect.top,
    target: null, mode: null, candidate: null, timer: null, frame: null,
    folderId: currentFolderId };
  const session = dragSession!;
  preview.style.setProperty('--compact-offset', `${session.offsetX - 12}px`);
  positionPreview(e);
  session.frame = requestAnimationFrame(() => {
    if (dragSession !== session) return;
    this.before(slot);
    sources.forEach(row => row.classList.add('drag-source'));
  });
  const options = { signal: controller.signal, capture: true };
  document.addEventListener('dragover', updateDrag, options);
  document.addEventListener('drop', finishDrag, options);
  document.addEventListener('dragend', returnDraggedItem, options);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      returnDraggedItem();
    }
  }, options);
  window.addEventListener('blur', returnDraggedItem, { signal: controller.signal });
  document.addEventListener('dragleave', event => {
    if (!event.relatedTarget && (event.clientX <= 0 || event.clientY <= 0)) {
      clearDragTarget();
      // Native dragleave can precede dragend when releasing/cancelling. Keep
      // the live row visible until its return animation takes over.
    }
  }, options);
}

function updateDrag(e:DragEvent) {
  const session = dragSession;
  if (!session) return;
  session.preview.style.visibility = '';
  positionPreview(e);
  let hit = document.elementFromPoint(e.clientX, e.clientY);
  const gridRect = itemsGrid.getBoundingClientRect();
  // Extend the list's rows and insertion slots across the window. Keep real
  // controls and breadcrumbs as their own targets rather than projecting them.
  if ((e.clientX < gridRect.left || e.clientX > gridRect.right) &&
      !hit?.closest<HTMLElement>('button, input, a, [role="button"], .breadcrumb-item')) {
    hit = document.elementFromPoint(gridRect.left + gridRect.width / 2, e.clientY);
  }
  const crumb = hit?.closest<HTMLElement>('.breadcrumb-item[data-folder-id]');
  const row = hit?.closest<HTMLElement>('.list-item.draggable');
  e.preventDefault();
  // Accept the browser event even over empty/invalid space. finishDrag still
  // validates the target and returns the row without moving any bookmarks.
  // Rejecting the native drop defers that return until the OS finishes cancelling.
  e.dataTransfer!.dropEffect = 'move';
  if (hit === session.slot) {
    if (session.nesting) requestDropIndicator(session.slot, 'restore');
    else if (session.candidate) clearDragTarget();
    return;
  }
  // The last insertion slot remains a valid destination below the list across
  // the window width. Do not leave a visible slot whose drop is cancelled.
  if (!row && !crumb && session.mode === 'after') {
    const remaining = session.rows.filter(item =>
      !session.ids.includes(item.dataset.itemId!) && item.dataset.type === session.target!.dataset.type);
    const slotRect = session.slot.getBoundingClientRect();
    if (session.target === remaining.at(-1) &&
        e.clientX >= 0 && e.clientX < window.innerWidth &&
        e.clientY >= slotRect.top && e.clientY < window.innerHeight &&
        !hit?.closest<HTMLElement>('button, input, a, [role="button"]')) return;
  }
  if (crumb) {
    selectFolderTarget(crumb, true);
  } else if (row && !session.ids.includes(row.dataset.itemId!)) {
    const rect = row.getBoundingClientRect();
    const y = e.clientY - rect.top;
    // Retain the active center target slightly beyond its entry boundaries.
    const edge = session.nesting ? 5 : 10;
    // Raindrop's Unsorted stays first and holds links only: folders cannot go
    // inside it, and nothing can be dropped above it.
    const pinned = row.hasAttribute('data-pinned');
    if (row.dataset.type === 'folder' && !(pinned && draggedItemType === 'folder') &&
        (draggedItemType === 'link' || y > edge && y < rect.height - edge)) {
      selectFolderTarget(row);
    } else if (row.dataset.type === draggedItemType) {
      const position = pinned || y >= rect.height / 2 ? 'after' : 'before';
      if (session.target !== row || session.mode !== position) requestDropIndicator(row, position);
    } else clearDragTarget();
  } else clearDragTarget();
}


/**
 * What a drop means for Raindrop sync, decided before anything moves.
 * Returns null when the drop should not happen (folders into Unsorted, or a
 * cancelled Stop syncing question). Uploads do not ask: the drop is the answer.
 */
async function planRaindropDrop(ids:string[], target:HTMLElement, mode:string, folderId:string) {
  // link / unlink: top-level folders entering / leaving the synced group.
  // leave: synced subfolders moving out of Raindrop (sync deletes them).
  // toSyncedGroup: synced subfolders dropped on the root crumb. They stay in
  // Raindrop as top-level collections, so they belong at the end of the synced group.
  const plan = { link: [] as string[], unlink: [] as string[], leave: [] as string[], toSyncedGroup: [] as string[] };
  if (!isRaindropConnected()) return { ...plan, origins: new Map<string, { parentId: string; index: number }>() };
  const items = (await Promise.all(ids.map(getBookmarkById))).filter((item): item is chrome.bookmarks.BookmarkTreeNode => item !== null);
  if (target.classList.contains('breadcrumb-item')) {
    // A breadcrumb can take items to another side: up to the root, or into a
    // folder on the other side. The same rules as rows apply.
    const destId = target.dataset.folderId!;
    const destSynced = destId !== ROOT_FOLDER_ID && await syncedRootOf(destId) !== null;
    for (const item of items) {
      if (item.parentId === destId) continue;
      const fromSynced = await syncedRootOf(item.id) !== null;
      if (destId === ROOT_FOLDER_ID) {
        if (!item.url && fromSynced) plan.toSyncedGroup.push(item.id);
      } else if (!destSynced && fromSynced && !item.url) {
        plan.leave.push(item.id);
      }
    }
  } else if (folderId !== ROOT_FOLDER_ID) {
    // Inside a folder, every row and every folder target is on the same side.
    return { ...plan, origins: new Map<string, { parentId: string; index: number }>() };
  } else if (mode === 'inside') {
    const targetId = target.dataset.itemId!;
    if (isRaindropUnsorted(targetId) && items.some(item => !item.url)) {
      showNotification('Unsorted holds bookmarks only');
      return null;
    }
    // Local items dropped into a synced folder get uploaded by the next sync.
    // A synced folder dropped into a local folder leaves Raindrop.
    if (!isRaindropFolder(targetId)) {
      for (const item of items) if (isRaindropFolder(item.id)) plan.unlink.push(item.id);
    }
  } else {
    const group = target.closest<HTMLElement>('.list-section')?.dataset.section;
    for (const item of items) {
      if (item.url) continue;
      if (group === 'synced' && !isRaindropFolder(item.id)) plan.link.push(item.id);
      else if (group === 'folders' && isRaindropFolder(item.id)) plan.unlink.push(item.id);
    }
  }
  // Leaving the synced group deletes the collection in Raindrop, so it asks first.
  if (!await confirmRaindropDeletion([...plan.unlink, ...plan.leave])) return null;
  // Where each folder that changes group sits now. If the background cannot
  // start or stop syncing it, the folder goes back to this spot.
  // Read from the browser itself: the cached copy of the tree can hold an
  // older index after other moves.
  const origins = new Map<string, { parentId: string; index: number }>();
  for (const id of [...plan.link, ...plan.unlink]) {
    const [node] = await chrome.bookmarks.get(id).catch(() => []);
    if (node?.parentId !== undefined && node.index !== undefined) origins.set(id, { parentId: node.parentId, index: node.index });
  }
  return { ...plan, origins };
}

type RaindropPlan = NonNullable<Awaited<ReturnType<typeof planRaindropDrop>>>;

function applyRaindropPlan(plan:RaindropPlan) {
  // Redraw the groups at once so the landing row is already in its new group.
  for (const id of plan.link) setFolderLinkedLocally(id, true);
  for (const id of plan.toSyncedGroup) setFolderLinkedLocally(id, true, { noRequest: true });
  if (plan.link.length) void addFoldersToRaindrop(plan.link, plan.origins);
  for (const id of plan.unlink) setFolderLinkedLocally(id, false);
  if (plan.unlink.length) void deleteFoldersFromRaindrop(plan.unlink, plan.origins);
  // Group changes that did not move a row in the browser still need an Undo.
  commitGroupChangeForUndo([...plan.link, ...plan.unlink]);
}

async function finishDrag(e:DragEvent) {
  if (!dragSession) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const session = dragSession;
  if (session.settling) return;
  const { ids, target, mode, folderId } = session;
  const targetId = target?.dataset.folderId! || target?.dataset.itemId!;
  if (!targetId || !mode) { await returnDraggedItem(); return; }
  // Raindrop: dropping into the synced group (or a synced folder) uploads; dropping
  // a synced folder into the other group stops syncing it (after a question).
  // Settle first: the native dragend that follows must not return the rows meanwhile.
  beginDragSettlement(session);
  const raindropPlan = await planRaindropDrop(ids, target!, mode, folderId);
  if (!raindropPlan) { await landBack(session); return; }
  const landing = animateDragLanding(session,
    (mode === 'inside' ? target : session.slot).getBoundingClientRect(), mode === 'inside');
  let didMove = false;
  try {
    if (mode === 'inside') {
      for (const id of ids) {
        if (await isFolderOrDescendant(id, targetId)) return;
      }
      const moves = [];
      for (const id of ids) {
        const item = await getBookmarkById(id);
        if (item && item.parentId !== targetId) moves.push(id);
      }
      if (!moves.length) return;
      await saveMoveForUndo(moves);
      for (const id of moves) {
        // A synced subfolder taken up to the root lands at the end of the synced group.
        const destination: chrome.bookmarks.MoveDestination = targetId === ROOT_FOLDER_ID && raindropPlan.toSyncedGroup.includes(id)
          ? { parentId: targetId, index: await syncedGroupEnd() } : { parentId: targetId };
        if (!await moveBookmark(id, destination)) throw new Error('Bookmark move failed');
      }
      didMove = true;
    } else {
      const bookmarks = await getBookmarks(folderId);
      const selected = new Set(ids);
      const moving = bookmarks.filter(item => selected.has(item.id));
      const remaining = bookmarks.filter(item => !selected.has(item.id));
      const index = remaining.findIndex(item => item.id === targetId);
      if (index < 0 || moving.length !== ids.length) return;
      remaining.splice(index + (mode === 'after' ? 1 : 0), 0, ...moving);
      if (remaining.every((item, i) => item.id === bookmarks[i].id)) {
        // The groups are drawn from one browser list, so a folder can change group
        // without changing its place in the browser. Sync still has to follow,
        // and Undo has to be able to put it back.
        await saveMoveForUndo([...raindropPlan.link, ...raindropPlan.unlink]);
        applyRaindropPlan(raindropPlan);
        return;
      }
      await saveMoveForUndo(bookmarks.map(item => item.id));
      const order = bookmarks.map(item => item.id);
      // Move from later to earlier indices, avoiding Chrome's forward-index adjustment.
      for (let i = 0; i < remaining.length; i++) {
        const id = remaining[i].id;
        // Speed: most rows are already in place; check that directly before
        // searching the whole list (in a 10,000-row folder the search for every
        // row added about 60 ms to each drop).
        if (order[i] === id) continue;
        const oldIndex = order.indexOf(id);
        if (!await moveBookmark(id, { parentId: folderId, index: i })) throw new Error('Bookmark move failed');
        order.splice(oldIndex, 1);
        order.splice(i, 0, id);
      }
      didMove = true;
    }
    // Reordering selected rows should keep them selected. Moving them into a
    // folder removes them from this list, so there is nothing here to retain.
    if (mode === 'inside' || !session.retainSelection) clearSelection();
    if (didMove) applyRaindropPlan(raindropPlan);
  } catch (error) {
    console.error('Error moving bookmarks:', error);
    showNotification('Could not move all items');
  } finally {
    const hiddenRows:HTMLElement[] = [];
    try {
      // A multi-row drop should always hand off as one stacked row and then
      // open, even when it lands back in its original position and Chrome
      // does not need to persist a new order.
      const expandAfterRender = mode !== 'inside' && ids.length > 1;
      if (expandAfterRender) await landing;
      // The keyed renderer retains nodes and drag classes: restore final layout under
      // the independent preview before measuring the committed destination.
      session.slot.remove();
      session.sources.forEach(row => { row.classList.remove('drag-source'); row.style.visibility = 'hidden'; });
      if (renderItemsCallback) await renderItemsCallback();
      if (session.retainSelection && mode !== 'inside') setItemSelection(ids);
      // The renderer has committed the final order. Hide its copies until the
      // floating row reaches that position, including when saving is very fast.
      for (const row of itemsGrid.querySelectorAll<HTMLElement>('.list-item[data-item-id]')) {
        if (ids.includes(row.dataset.itemId!)) {
          row.style.visibility = 'hidden';
          hiddenRows.push(row);
        }
      }
      if (!expandAfterRender) await landing;
      const expandedMultiple = expandAfterRender && hiddenRows.length > 1;
      if (expandedMultiple) {
        await expandRenderedRows(session, hiddenRows);
      }
      // A later redraw (for example the sync status arriving) can replace the row
      // node; look it up again rather than flying to a detached node at (0, 0).
      let destination = hiddenRows.find(row => row.dataset.itemId! === session.primaryId);
      if (destination && !destination.isConnected) {
        destination = itemsGrid.querySelector<HTMLElement>(`.list-item[data-item-id="${CSS.escape(session.primaryId)}"]`) ?? undefined;
        if (destination) { destination.style.visibility = 'hidden'; hiddenRows.push(destination); }
      }
      if (destination?.isConnected && !expandedMultiple) {
        const actual = destination.getBoundingClientRect();
        const shown = session.preview.getBoundingClientRect();
        // A failed move lands back at the real, unchanged position.
        if (Math.abs(actual.top - shown.top) > 1 || Math.abs(actual.left - shown.left) > 1) {
          session.preview.getAnimations().forEach(animation => animation.cancel());
          Object.assign(session.preview.style, {
            left: `${shown.left}px`, top: `${shown.top}px`, width: `${shown.width}px`
          });
          await animateDragLanding(session, actual);
        }
      }
    } finally {
      hiddenRows.forEach(row => { row.style.visibility = ''; });
      if (dragSession === session) cleanupDragState();
    }
  }
}

// ============================================
// GETTERS FOR MODAL ELEMENTS
// ============================================

export function getModalElements() {
  return {
    deleteModalOverlay, deleteConfirmBtn
  };
}
