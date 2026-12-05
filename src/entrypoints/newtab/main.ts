import { required, closest } from '../../dom';
// ============================================
// MAIN.JS - Entry Point (Chrome Native Bookmarks)
// ============================================

// Import state
import {
  currentFolderId, setCurrentFolderId, navigationStack, setNavigationStack, isSearchMode, eventDelegationInitialized,
  setEventDelegationInitialized, isDragging, ROOT_FOLDER_ID, deletingItemId, deletingItemIds,
  getSelectionSize, getSelectedIdsArray
} from '../../modules/state';

// Import utilities
import {
  isValidUrl, getTitleFromUrl, showPasteNotification, navigateToUrl, showNotification,
  openAskTarget, getFolderIconSvg, prepareFolderIcons
} from '../../modules/utils';

// Import storage (Chrome bookmarks API)
import {
  initFaviconCache, loadTheme, initThemePicker, loadFolderIcons, clearLegacySearchHistory,
  fetchPageTitle, createBookmark, deleteBookmark,
  saveForUndo, performUndo, canUndo, saveCreateForUndo, loadBookmarkSearchEntries,
  hideThemePicker, isThemePickerOpen, moveThemePickerSelection, confirmThemePickerSelection, getFolderIconName
} from '../../modules/storage';

// Import navigation
import {
  renderBreadcrumb, navigateToFolder, handlePopState, initializeHistoryState,
  startInlineFolderEdit, getNavigationStackForFolder
} from '../../modules/navigation';

// Import search
import {
  initSearchElements, enterSearchMode, exitSearchMode, handleSearchInput, showMoreHistory
} from '../../modules/search';

// Import render
import { initRenderElements, renderItems } from '../../modules/render';

// Import interactions
import {
  initInteractionElements, setRenderCallbacks, openDeleteModal, openDeleteModalMultiple,
  closeDeleteModal, initContextMenu, showContextMenu, hideContextMenu, isContextMenuActive,
  showContextMenuFromKeyboard,
  initMultiSelect, clearSelection, toggleItemSelection, selectAllItems, openSelectedLinks,
  setItemSelection, moveFocusedItems, isKeyboardReorderActive,
  handleDragStart, getModalElements
} from '../../modules/interactions';

// Import keyboard
import {
  initKeyboardElements, setKeyboardCallbacks, initKeyboardShortcuts, focusItem,
  focusItemById, resetKeyboardFocus
} from '../../modules/keyboard';

// Import import/export
import { initImportExport, setImportExportCallbacks } from '../../modules/importExport';
import { initMoreMenu } from '../../modules/moreMenu';
import { initRaindrop, handleRaindropStatusClick, refreshRaindropStatusTime } from '../../modules/raindrop';

// ============================================
// DOM ELEMENTS
// ============================================

const itemsGrid = required('items-grid');
const breadcrumb = required('breadcrumb');
const searchInput = required<HTMLInputElement>('search-input');
const DELETE_ANIMATION_DURATION_MS = 200;

function getHoverableListItem(target:EventTarget | null) {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLElement>('.list-item:not(.inline-folder-item):not(.inline-bookmark-item)');
}

function showListHover(item:HTMLElement) {
  if (!itemsGrid.contains(item) || item.classList.contains('selected')) {
    hideListHover();
    return;
  }

  const gridRect = itemsGrid.getBoundingClientRect();
  const itemRect = item.getBoundingClientRect();
  const startsFresh = !itemsGrid.classList.contains('list-hover-active');

  if (startsFresh) itemsGrid.classList.add('list-hover-reset');

  itemsGrid.style.setProperty('--list-hover-x', `${itemRect.left - gridRect.left}px`);
  itemsGrid.style.setProperty('--list-hover-y', `${itemRect.top - gridRect.top}px`);
  itemsGrid.style.setProperty('--list-hover-width', `${itemRect.width}px`);
  itemsGrid.style.setProperty('--list-hover-height', `${itemRect.height}px`);

  if (startsFresh) {
    // Commit the new position while movement is disabled. Otherwise the
    // browser can animate here from the last row after the pointer re-enters.
    getComputedStyle(itemsGrid, '::before').transform;
    itemsGrid.classList.remove('list-hover-reset');
  }

  itemsGrid.classList.add('list-hover-active');
}

function hideListHover() {
  itemsGrid.classList.remove('list-hover-active');
  itemsGrid.classList.add('list-hover-reset');
}

function showListFocus(item:HTMLElement, animate = true) {
  if (!itemsGrid.contains(item)) {
    hideListFocus();
    return;
  }

  const gridRect = itemsGrid.getBoundingClientRect();
  const itemRect = item.getBoundingClientRect();
  const startsFresh = !itemsGrid.classList.contains('list-focus-active');
  const shouldSnap = startsFresh || !animate;

  if (shouldSnap) itemsGrid.classList.add('list-focus-reset');

  itemsGrid.style.setProperty('--list-focus-x', `${itemRect.left - gridRect.left}px`);
  itemsGrid.style.setProperty('--list-focus-y', `${itemRect.top - gridRect.top}px`);
  itemsGrid.style.setProperty('--list-focus-width', `${itemRect.width}px`);
  itemsGrid.style.setProperty('--list-focus-height', `${itemRect.height}px`);

  if (shouldSnap) {
    getComputedStyle(itemsGrid, '::after').transform;
    itemsGrid.classList.remove('list-focus-reset');
  }

  itemsGrid.classList.add('list-focus-active');
}

function hideListFocus() {
  itemsGrid.classList.remove('list-focus-active');
  itemsGrid.classList.add('list-focus-reset');
}

async function animateVisibleDeletion(itemIds:string[]) {
  const rows = itemIds.flatMap(itemId => Array.from(document.querySelectorAll<HTMLElement>(
    `.list-item[data-item-id="${CSS.escape(String(itemId))}"]`
  )));

  if (rows.length === 0) return [];

  await new Promise(resolve => requestAnimationFrame(() => {
    rows.forEach(row => row.classList.add('is-deleting'));
    setTimeout(resolve, DELETE_ANIMATION_DURATION_MS);
  }));

  return rows;
}

function animateRestoredItems(itemIds:string[] = []) {
  const rows = itemIds.flatMap(itemId => Array.from(document.querySelectorAll<HTMLElement>(
    `.list-item[data-item-id="${CSS.escape(String(itemId))}"]`
  )));

  rows.forEach(row => row.classList.add('is-restoring'));
  setTimeout(() => {
    rows.forEach(row => row.classList.remove('is-restoring'));
  }, DELETE_ANIMATION_DURATION_MS);
}

// ============================================
// CRUD OPERATIONS (Chrome Bookmarks API)
// ============================================

async function addItem(title:string, url:string, parentId = currentFolderId) {
  const bookmark = await createBookmark(parentId, title, url);
  if (bookmark) {
    saveCreateForUndo(bookmark);
    renderItems();
    renderBreadcrumb();
  }
  if (!bookmark) showNotification('Could not add bookmark');
  return bookmark;
}

async function deleteItem(itemId:string) {
  // Save bookmark data for undo before deleting
  try { await saveForUndo([itemId], 'delete'); } catch(error) {
    console.error('Could not prepare deletion:',error);showNotification('Could not delete bookmark');return false;
  }

  const animatedRows = await animateVisibleDeletion([itemId]);

  const success = await deleteBookmark(itemId);

  if (success) {
    // If the deleted item was the current folder, navigate to root
    if (itemId === currentFolderId) {
      setCurrentFolderId(ROOT_FOLDER_ID);
      renderBreadcrumb();
    }
    renderItems();
  } else {
    animatedRows.forEach(row => row.classList.remove('is-deleting'));
  }

  if (!success) showNotification('Could not delete bookmark');
  return success;
}

async function cutBookmarks(itemIds:string[]) {
  try { await saveForUndo(itemIds, 'delete'); } catch(error) {
    console.error('Could not prepare cut:',error);showNotification('Could not cut bookmarks');return false;
  }
  const animatedRows = await animateVisibleDeletion(itemIds);
  const results = [];

  for (const itemId of itemIds) {
    results.push(await deleteBookmark(itemId));
  }

  if (results.every(Boolean)) {
    clearSelection();
    await renderItems();
    renderBreadcrumb();
    showNotification(itemIds.length > 1 ? 'Bookmarks cut' : 'Bookmark cut');
    return true;
  }

  animatedRows.forEach(row => row.classList.remove('is-deleting'));
  await renderItems();
  showNotification('Could not cut all bookmarks');
  return false;
}

// Undo function
async function handleUndo() {
  if (!canUndo()) {
    return;
  }

  const result = await performUndo();
  if (!result.success) showNotification(result.message);

  if (result.success) {
    showNotification(result.message);
    await renderItems();
    animateRestoredItems(result.restoredItemIds);
    renderBreadcrumb();
  }
}

// ============================================
// NAVIGATION WRAPPER
// ============================================

function navigateToFolderWrapper(
  folderId:string,
  pushState = true,
  autoFocusFirst = false,
  restoreFullPath = false,
  restoreFocusItemId:string | null = null
) {
  return navigateToFolder(folderId, pushState, autoFocusFirst, {
    renderItems,
    renderBreadcrumb,
    resetKeyboardFocus,
    focusItem,
    focusItemById,
    restoreFullPath,
    restoreFocusItemId
  });
}

// ============================================
// SEARCH WRAPPER
// ============================================

function exitSearchModeWrapper() {
  exitSearchMode(renderItems, renderBreadcrumb, resetKeyboardFocus);
}

function enterSearchModeWrapper(initialChar = '') {
  enterSearchMode(initialChar, focusItem);
}

// ============================================
// EVENT DELEGATION
// ============================================

function initEventDelegation() {
  if (eventDelegationInitialized) return;
  setEventDelegationInitialized(true);

  itemsGrid.addEventListener('pointerover', (e) => {
    const item = getHoverableListItem(e.target);
    if (item) showListHover(item);
  });

  itemsGrid.addEventListener('pointerout', (e) => {
    const item = getHoverableListItem(e.target);
    if (!item) return;

    const nextItem = getHoverableListItem(e.relatedTarget);
    if (nextItem && itemsGrid.contains(nextItem)) return;
    hideListHover();
  });

  itemsGrid.addEventListener('pointerleave', hideListHover);

  // Click delegation for items grid
  itemsGrid.addEventListener('click', async (e) => {
    // Find clicked list item
    const listItem = closest(e.target, '.list-item, .url-item, .suggestion-item, .browser-history-item');
    if (!listItem) return;

    const itemType = listItem.dataset.type;
    const itemId = listItem.dataset.itemId!;

    if (itemType === 'history-more') {
      showMoreHistory();
      return;
    }

    // URL items
    if (listItem.classList.contains('url-item')) {
      const url = listItem.dataset.url!;
      navigateToUrl(url);
      return;
    }

    // Search suggestion items
    if (listItem.classList.contains('suggestion-item')) {
      const suggestionText = listItem.dataset.suggestion;
      if (suggestionText) {
        openAskTarget(suggestionText, listItem.dataset.provider, e.metaKey || e.ctrlKey);
      }
      return;
    }

    // Chrome page items
    if (listItem.classList.contains('chrome-page-item')) {
      e.preventDefault();
      const href = listItem.getAttribute('href');
      if (href) {
        navigateToUrl(href);
      }
      return;
    }

    // Shift+Click for multi-select
    if (e.shiftKey && !isSearchMode) {
      e.preventDefault();
      e.stopPropagation();
      toggleItemSelection(itemId, listItem);
      const focusedIds = getSelectedIdsArray();
      if (focusedIds.includes(itemId)) {
        focusItemById(itemId, true);
      } else if (focusedIds.length > 0) {
        focusItemById(focusedIds[focusedIds.length - 1], true);
      } else {
        resetKeyboardFocus();
      }
      return;
    }

    // Folder clicks
    if (itemType === 'folder') {
      if (getSelectionSize() > 0) {
        clearSelection();
      }
      const openedFromSearch = isSearchMode;
      if (openedFromSearch) {
        exitSearchModeWrapper();
      }
      await navigateToFolderWrapper(itemId, true, false, openedFromSearch);
      return;
    }

    // Link clicks
    if (itemType === 'link') {
      if (getSelectionSize() > 0 && !e.shiftKey) {
        clearSelection();
      }

      const href = listItem.getAttribute('href');
      if (href && href.startsWith('chrome://')) {
        e.preventDefault();
        chrome.tabs.update({ url: href });
      }
    }
  });

  // Context menu delegation
  itemsGrid.addEventListener('contextmenu', (e) => {
    const listItem = closest(e.target, '.list-item[data-item-id], .browser-history-item');
    if (listItem) {
      e.preventDefault();
      e.stopPropagation();
      const itemId = listItem.dataset.itemId!;
      showContextMenu(e.clientX, e.clientY, itemId, listItem);
    }
  });

  // Drag and drop delegation
  itemsGrid.addEventListener('dragstart', (e) => {
    const draggable = closest(e.target, '.list-item.draggable');
    if (draggable) {
      handleDragStart.call(draggable, e);
    }
  });

  // Prevent link navigation when dragging
  itemsGrid.addEventListener('click', (e) => {
    if (isDragging) {
      const link = closest(e.target, 'a.list-item');
      if (link) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
  }, true);

  // Breadcrumb delegation
  breadcrumb.addEventListener('pointerenter', () => refreshRaindropStatusTime(breadcrumb));
  breadcrumb.addEventListener('click', (e) => {
    const syncButton = closest(e.target, '.breadcrumb-sync-button');
    if (syncButton) {
      handleRaindropStatusClick(syncButton.dataset.action);
      return;
    }
    if (closest(e.target, '.breadcrumb-sync')) return;
    const breadcrumbItem = closest(e.target, '.breadcrumb-item');
    if (breadcrumbItem) {
      const folderId = breadcrumbItem.dataset.folderId!;
      navigateToFolderWrapper(folderId);
      return;
    }

    const currentFolder = closest(e.target, '.breadcrumb-current');
    if (currentFolder && !currentFolder.classList.contains('breadcrumb-non-interactive')) {
      startInlineFolderEdit(currentFolder, renderItems);
    }
  });


}

// ============================================
// MODAL EVENT LISTENERS
// ============================================

function initModalEventListeners() {
  const { deleteModalOverlay, deleteConfirmBtn } = getModalElements();

  // Delete modal
  deleteModalOverlay.addEventListener('click', (e) => {
    if (e.target === deleteModalOverlay) closeDeleteModal();
  });

  deleteConfirmBtn.addEventListener('click', async () => {
    if (deletingItemIds.length > 1) {
      const itemIds = [...deletingItemIds];
      closeDeleteModal();

      // Save for undo before deleting multiple items
      try { await saveForUndo(itemIds, 'delete'); } catch(error) {
        console.error('Could not prepare deletion:',error);showNotification('Could not delete bookmarks');return;
      }
      const animatedRows = await animateVisibleDeletion(itemIds);

      // Delete multiple items
      let failed = 0;
      for (const itemId of itemIds) {
        if (!await deleteBookmark(itemId)) failed++;
      }
      if (failed) {
        animatedRows.forEach(row => row.classList.remove('is-deleting'));
        showNotification('Could not delete all bookmarks');
      }

      clearSelection();
      renderItems();
    } else if (deletingItemId) {
      const itemId = deletingItemId;
      closeDeleteModal();
      await deleteItem(itemId);
    }
  });
}

// ============================================
// PASTE HANDLER
// ============================================

function initPasteHandler() {
  document.addEventListener('paste', async (e) => {
    const activeElement = document.activeElement as HTMLElement;
    const isInputFocused = activeElement.tagName === 'INPUT' ||
                           activeElement.tagName === 'TEXTAREA' ||
                           activeElement.isContentEditable;

    const deleteModalOverlay = required('delete-modal-overlay');

    const isModalOpen = deleteModalOverlay.classList.contains('active');

    if (isInputFocused || isModalOpen) {
      return;
    }

    const clipboardText = (e.clipboardData?.getData('text') ?? '').trim();

    if (!clipboardText) return;

    if (isValidUrl(clipboardText)) {
      e.preventDefault();

      const parentId = currentFolderId;
      const domainTitle = getTitleFromUrl(clipboardText);

      const fetchedTitle = await fetchPageTitle(clipboardText);
      const title = fetchedTitle || domainTitle;

      const added = await addItem(title, clipboardText, parentId);
      if (added) showPasteNotification(title);
    }
  });
}

// ============================================
// CHROME BOOKMARKS EVENT LISTENERS
// ============================================

async function reconcileNavigation() {
  const folderId = currentFolderId;
  const stack = await getNavigationStackForFolder(folderId);
  if (folderId !== currentFolderId) return;
  const target = stack ? folderId : ROOT_FOLDER_ID;
  const nextStack = stack ?? [];
  if (target !== currentFolderId || JSON.stringify(nextStack) !== JSON.stringify(navigationStack)) {
    setCurrentFolderId(target);
    setNavigationStack(nextStack);
    resetKeyboardFocus();
    history.replaceState({ folderId: target, navigationStack: nextStack }, '', target === ROOT_FOLDER_ID ? location.pathname : `#folder/${target}`);
  }
  await renderItems();
  await renderBreadcrumb();
}

// Raindrop sync can create thousands of bookmarks in a row. Re-reading and
// redrawing the page for each one slowed the first sync of a 3000-bookmark
// account from 9 s to 15 s, so these events redraw right away once, then at
// most every 150 ms while they keep coming.
const EXTERNAL_RENDER_GAP_MS = 150;
// Raindrop status changes (a sync run finished, a folder changed group) redraw
// the list, but never in the middle of a drag: rebuilding the rows under the
// pointer dropped the drag now and then. The redraw waits until the drop is done.
let raindropRenderTimer: ReturnType<typeof setTimeout> | null = null;
function renderAfterRaindropChange() {
  if (isDragging) {
    raindropRenderTimer ??= setTimeout(() => { raindropRenderTimer = null; renderAfterRaindropChange(); }, 100);
    return;
  }
  void renderItems();
  void renderBreadcrumb();
}

let externalRenderTimer: ReturnType<typeof setTimeout> | null = null;
let externalRenderPending = false;
function renderAfterExternalChange() {
  if (externalRenderTimer) { externalRenderPending = true; return; }
  void renderItems();
  void renderBreadcrumb();
  externalRenderTimer = setTimeout(function flush() {
    if (!externalRenderPending) { externalRenderTimer = null; return; }
    externalRenderPending = false;
    if (!isDragging) { void renderItems(); void renderBreadcrumb(); }
    externalRenderTimer = setTimeout(flush, EXTERNAL_RENDER_GAP_MS);
  }, EXTERNAL_RENDER_GAP_MS);
}

function initBookmarkListeners() {
  // Listen for bookmark changes made outside the extension
  chrome.bookmarks.onCreated.addListener(() => {
    if (!isDragging) renderAfterExternalChange();
  });

  chrome.bookmarks.onRemoved.addListener(() => {
    if (!isDragging) void reconcileNavigation();
  });

  chrome.bookmarks.onChildrenReordered.addListener(() => { void renderItems(); void renderBreadcrumb(); });
  chrome.bookmarks.onImportEnded.addListener(() => { void renderItems(); void renderBreadcrumb(); });
  chrome.bookmarks.onChanged.addListener(() => renderAfterExternalChange());

  chrome.bookmarks.onMoved.addListener((id, moveInfo) => {
    // Drag settlement renders once after all native bookmark moves complete.
    // Rendering each onMoved event would replace the temporary expanding stack
    // before its landing animation can finish.
    if (isDragging || isKeyboardReorderActive()) return;
    void reconcileNavigation();
  });
}

// ============================================
// INITIALIZATION
// ============================================

async function init() {
  // Helper to defer non-critical work until the main thread is idle.
  const runIdle = (fn:()=>void) => {
    if (typeof requestIdleCallback !== 'undefined') {
      requestIdleCallback(fn, { timeout: 500 });
    } else {
      setTimeout(fn, 0);
    }
  };

  // Start the shared bookmark snapshot alongside appearance settings.
  // IndexedDB and legacy cleanup must not hold up the first render.
  void initFaviconCache();
  void loadBookmarkSearchEntries();
  await Promise.all([loadTheme(), loadFolderIcons()]);
  document.body.style.visibility = '';
  initThemePicker();
  let folderIconRefreshVersion = 0;
  document.addEventListener('folder-icons-changed', () => {
    const version = ++folderIconRefreshVersion;
    const visible = [...itemsGrid.querySelectorAll<HTMLElement>('.list-item[data-type="folder"]')]
      .filter(row => row.dataset.itemId)
      .map(row => ({ row, id: row.dataset.itemId!, name: getFolderIconName(row.dataset.itemId!) }));
    void prepareFolderIcons([...visible.map(item => item.name), getFolderIconName(currentFolderId)]).then(() => {
      if (version !== folderIconRefreshVersion) return;
      for (const { row, id, name } of visible) {
        if (!row.isConnected || row.dataset.itemId !== id || getFolderIconName(id) !== name) continue;
        const icon = row.querySelector<HTMLElement>('.list-item-icon');
        if (icon) icon.innerHTML = getFolderIconSvg(name);
      }
    });
  });

  // Initialize DOM elements for all modules
  initSearchElements();
  initRenderElements();
  initInteractionElements();
  initKeyboardElements();

  // Set callbacks
  setRenderCallbacks(renderItems, renderBreadcrumb);
  setImportExportCallbacks(renderItems);
  setKeyboardCallbacks({
    navigateToFolder: navigateToFolderWrapper,
    exitSearchMode: exitSearchModeWrapper,
    enterSearchMode: enterSearchModeWrapper,
    deleteItem,
    selectAll: selectAllItems,
    openSelectedLinks,
    clearSelection,
    openDeleteModal,
    openDeleteModalMultiple,
    getSelectionSize,
    getSelectedIds: getSelectedIdsArray,
    cutBookmarks,
    undo: handleUndo,
    hideContextMenu,
    isContextMenuActive,
    showContextMenuFromKeyboard,
    hideThemePicker,
    isThemePickerOpen,
    moveThemePickerSelection,
    confirmThemePickerSelection,
    setItemSelection,
    moveFocusedItems,
    updateListHighlight: (item:HTMLElement|null, options:{animate?:boolean} = {}) => item
      ? showListFocus(item, options.animate !== false)
      : hideListFocus()
  });

  // Initialize event delegation and context menu early for interactivity.
  initMultiSelect();
  initKeyboardShortcuts();
  initPasteHandler();
  initEventDelegation();
  initContextMenu(deleteItem, navigateToFolderWrapper, exitSearchModeWrapper);
  initImportExport();
  initMoreMenu();
  // Raindrop: clouds on linked folders and the status line refresh when sync changes.
  initRaindrop(renderAfterRaindropChange);

  // Initialize modal listeners and bookmark listeners
  initModalEventListeners();
  initBookmarkListeners();

  // Initialize history state
  await initializeHistoryState(renderItems, renderBreadcrumb);

  // Render if not already rendered
  if (!window.location.hash.startsWith('#folder/')) {
    renderItems();
    renderBreadcrumb();
  }

  // Set up popstate listener
  window.addEventListener('popstate', (e) => handlePopState(e, renderItems, renderBreadcrumb));

  // Set up search input listener
  searchInput.addEventListener('input', (e) => {
    handleSearchInput(e, focusItem, resetKeyboardFocus, exitSearchModeWrapper);
  });

  // Defer non-critical work to keep first paint fast.
  runIdle(() => {
    void clearLegacySearchHistory();

  });
}

// Start the app
void init().catch(error => { console.error('Startup failed:', error); document.body.style.visibility = ''; showNotification('Could not load bookmarks'); });
