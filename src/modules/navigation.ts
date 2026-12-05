type RenderCallback = () => void | Promise<void>;
interface NavigationCallbacks { renderItems?: RenderCallback; renderBreadcrumb?: RenderCallback; resetKeyboardFocus?: () => void; focusItem?: (index: number) => void; focusItemById?: (id: string) => boolean; restoreFullPath?: boolean; restoreFocusItemId?: string | null }
let navigationVersion = 0;
// ============================================
// NAVIGATION MODULE (Chrome Native Bookmarks)
// ============================================

import {
  currentFolderId, setCurrentFolderId, navigationStack, setNavigationStack, clearSelectionState,
  ROOT_FOLDER_ID, inlineFolderMode, inlineFolderParentId, inlineBookmarkMode,
  inlineBookmarkParentId
} from './state';
import { escapeHtml, showNotification } from './utils';
import { getRaindropStatusView, isPinnedFolder } from './raindrop';
import {
  getBookmarkById, getBookmarks, updateBookmark, getTotalBookmarkCount, saveEditForUndo
} from './storage';

// ============================================
// FOLDER OPERATIONS
// ============================================

// Get folder by ID
export async function getFolderById(folderId: string) {
  if (folderId === ROOT_FOLDER_ID) {
    return { id: ROOT_FOLDER_ID, title: 'Bookmarks', parentId: '0' };
  }
  const bookmark = await getBookmarkById(folderId);
  // Return only if it's a folder (no url)
  return bookmark && !bookmark.url ? bookmark : null;
}

// Build the canonical path from the bookmarks root to a folder.
export async function getNavigationStackForFolder(folderId: string) {
  if (folderId === ROOT_FOLDER_ID) return [];

  const stack: string[] = [];
  const visited = new Set();
  let currentId: string | undefined = folderId;

  while (currentId && currentId !== ROOT_FOLDER_ID) {
    if (visited.has(currentId)) return null;
    visited.add(currentId);

    const folder = await getFolderById(currentId);
    if (!folder) return null;

    stack.unshift(currentId);
    currentId = folder.parentId;
  }

  return currentId === ROOT_FOLDER_ID ? stack : null;
}

// ============================================
// BREADCRUMB
// ============================================

// Build breadcrumb path
export async function getBreadcrumbPath() {
  const totalBookmarks = await getTotalBookmarkCount();
  const rootTitle = `${totalBookmarks} bookmark${totalBookmarks !== 1 ? 's' : ''}`;
  const path = [{ id: ROOT_FOLDER_ID, title: rootTitle }];

  for (const folderId of navigationStack) {
    const folder = await getFolderById(folderId);
    if (folder) {
      path.push({ id: folder.id, title: folder.title });
    }
  }

  return path;
}

// Render breadcrumb navigation
let breadcrumbVersion = 0;

export async function renderBreadcrumb() {
  const version = ++breadcrumbVersion;
  const folderId = currentFolderId;
  const isCurrent = () => version === breadcrumbVersion && folderId === currentFolderId;
  const breadcrumb = document.getElementById('breadcrumb');
  if (!breadcrumb) return;
  const draft = breadcrumb.querySelector<HTMLInputElement>('.breadcrumb-edit-input');
  if (draft?.dataset.folderId === folderId) return;
  const totalBookmarks = await getTotalBookmarkCount();
  const bookmarks = await getBookmarks(folderId);
  if (!isCurrent()) return;
  const hasAnyItems = folderId !== ROOT_FOLDER_ID || totalBookmarks > 0 || bookmarks.length > 0;

  // Check if inline create mode is active (user clicked add bookmark/folder)
  // If so, show breadcrumb even when there are 0 items
  const isInlineFolderCreate = inlineFolderMode === 'create' && inlineFolderParentId === currentFolderId;
  const isInlineBookmarkCreate = inlineBookmarkMode === 'create' && inlineBookmarkParentId === currentFolderId;
  const shouldShowBreadcrumb = hasAnyItems || isInlineFolderCreate || isInlineBookmarkCreate;

  // Hide breadcrumbs only at the empty root when no inline creation is active.
  if (!shouldShowBreadcrumb) {
    breadcrumb.style.display = 'none';
    return;
  }

  const path = await getBreadcrumbPath();
  if (!isCurrent()) return;
  // A rename may have started while this redraw waited for bookmark data:
  // redrawing now would throw away the open field and what was typed in it.
  if (breadcrumb.querySelector<HTMLInputElement>('.breadcrumb-edit-input')?.dataset.folderId === folderId) return;
  breadcrumb.style.display = '';
  const isAtRoot = path.length === 1;

  breadcrumb.classList.toggle('breadcrumb-has-sync', isAtRoot && Boolean(getRaindropStatusView()));
  breadcrumb.innerHTML = path.map((item, index) => {
    const isLast = index === path.length - 1;

    if (isLast) {
      const nonInteractiveClass = isAtRoot ? ' breadcrumb-non-interactive' : '';
      // At the root, the Raindrop status sits at the right end of the row
      // (shown on hover, or always when something needs attention).
      const sync = isAtRoot ? getRaindropStatusView() : null;
      const syncHtml = sync ? `<span class="breadcrumb-sync"${sync.attention ? ' data-attention=""' : ''}>`
        + (sync.text ? `<span class="breadcrumb-sync-text"${sync.title ? ` title="${escapeHtml(sync.title)}"` : ''}>${escapeHtml(sync.text)}</span>` : '')
        + (sync.button ? `<button type="button" class="breadcrumb-sync-button" data-action="${sync.button.action}"`
          + `${sync.title && !sync.text ? ` title="${escapeHtml(sync.title)}"` : ''}${sync.button.disabled ? ' disabled' : ''}>${escapeHtml(sync.button.label)}</button>` : '')
        + '</span>' : '';
      return `<span class="breadcrumb-current${nonInteractiveClass}" data-folder-id="${item.id}">${escapeHtml(item.title)}</span>${syncHtml}`;
    }

    return `
      <span class="breadcrumb-item" data-folder-id="${item.id}">${escapeHtml(item.title)}</span>
      <span class="breadcrumb-separator">/</span>
    `;
  }).join('');
}

// Start inline editing of folder name in breadcrumb
export function startInlineFolderEdit(element: HTMLElement, renderItems: RenderCallback) {
  const folderId = element.dataset.folderId;
  if (!folderId || folderId === ROOT_FOLDER_ID || isPinnedFolder(folderId)) return;

  getFolderById(folderId).then(folder => {
    if (!folder || !element.isConnected || folderId !== currentFolderId) return;

    const currentText = folder.title;
    const input = document.createElement('input');
    input.type = 'text';
    input.value = currentText;
    input.className = 'breadcrumb-edit-input';
    input.dataset.folderId = folderId;

    element.replaceWith(input);
    // The field grows with its text through CSS (field-sizing: content). Sizing
    // it by hand from scrollWidth left out the side padding, so the start of the
    // name was cut off and the text jumped while typing.
    if (!CSS.supports('field-sizing', 'content')) {
      const resizeInput = () => {
        const style = getComputedStyle(input);
        input.style.width = '0';
        input.style.width = `${input.scrollWidth + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)}px`;
      };
      resizeInput();
      input.addEventListener('input', resizeInput);
    }
    input.focus();
    input.select();

    const saveEdit = async () => {
      const newTitle = input.value.trim();
      try {
        if (newTitle && newTitle !== currentText) {
          await saveEditForUndo(folderId);
          if (!await updateBookmark(folderId, newTitle)) throw new Error('Folder rename failed');
        }
      } catch (error) {
        console.error('Could not rename folder:', error);
        showNotification('Could not save changes');
      }
      input.remove();
      renderBreadcrumb();
      renderItems();
    };

    input.addEventListener('blur', saveEdit);

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        input.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        input.removeEventListener('blur', saveEdit);
        input.remove();
        renderBreadcrumb();
      }
    });
  });
}

// ============================================
// NAVIGATION
// ============================================

// Navigate to a specific folder
export async function navigateToFolder(folderId: string, pushState = true, autoFocusFirst = false, callbacks: NavigationCallbacks = {}) {
  const {
    renderItems,
    renderBreadcrumb: renderBreadcrumbCallback,
    resetKeyboardFocus,
    focusItem,
    focusItemById,
    restoreFullPath = false,
    restoreFocusItemId = null
  } = callbacks;

  const version = ++navigationVersion;
  // Clear selection when navigating
  clearSelectionState();
  document.querySelectorAll('.list-item.selected').forEach(el => {
    el.classList.remove('selected', 'selection-first', 'selection-middle', 'selection-last', 'selection-single');
  });

  if (folderId === ROOT_FOLDER_ID) {
    setCurrentFolderId(ROOT_FOLDER_ID);
    setNavigationStack([]);
  } else {
    const restoredStack = restoreFullPath
      ? await getNavigationStackForFolder(folderId)
      : null;

    if (version !== navigationVersion) return;
    if (restoreFullPath && !restoredStack) {
      folderId = ROOT_FOLDER_ID;
      setCurrentFolderId(ROOT_FOLDER_ID);
      setNavigationStack([]);
    } else if (restoredStack) {
      setNavigationStack(restoredStack);
      setCurrentFolderId(folderId);
    } else {
      const stackIndex = navigationStack.indexOf(folderId);

      if (stackIndex >= 0) {
        setNavigationStack(navigationStack.slice(0, stackIndex + 1));
        setCurrentFolderId(folderId);
      } else {
        const newStack = [...navigationStack, folderId];
        setNavigationStack(newStack);
        setCurrentFolderId(folderId);
      }
    }
  }

  // Update browser history
  if (pushState) {
    const state = { folderId, navigationStack: [...navigationStack] };
    const hash = folderId === ROOT_FOLDER_ID ? '' : `#folder/${folderId}`;
    history.pushState(state, '', hash || window.location.pathname);
  }

  // Reset keyboard focus
  if (resetKeyboardFocus) {
    resetKeyboardFocus();
  }

  const renderPromise = renderItems ? renderItems() : null;
  if (renderBreadcrumbCallback) renderBreadcrumbCallback();

  // Restore the folder we came from, with the first item as a fallback.
  if ((autoFocusFirst || restoreFocusItemId) && focusItem) {
    await renderPromise;
    if (folderId === currentFolderId) {
      const restored = restoreFocusItemId && focusItemById
        ? focusItemById(restoreFocusItemId)
        : false;
      if (!restored && autoFocusFirst) focusItem(0);
    }
  }
}

// Handle browser back/forward navigation
export async function handlePopState(event: PopStateEvent, renderItems: RenderCallback, renderBreadcrumbCallback: RenderCallback) {
  const hash = window.location.hash;
  const target = event.state?.folderId || (hash.startsWith('#folder/') ? hash.replace('#folder/', '') : ROOT_FOLDER_ID);
  const version = navigationVersion + 1;
  // Saved history entries can outlive their folder or its original parent path.
  await restoreNavigationToFolder(target, renderItems, renderBreadcrumbCallback);
  if (version !== navigationVersion) return;
  history.replaceState({ folderId: currentFolderId, navigationStack: [...navigationStack] }, '',
    currentFolderId === ROOT_FOLDER_ID ? window.location.pathname : `#folder/${currentFolderId}`);
}

// Restore navigation stack to a specific folder
export async function restoreNavigationToFolder(targetFolderId: string, renderItems: RenderCallback, renderBreadcrumbCallback: RenderCallback) {
  const version = ++navigationVersion;
  const stack = await getNavigationStackForFolder(targetFolderId);
  if (version !== navigationVersion) return;

  if (!stack) {
    setCurrentFolderId(ROOT_FOLDER_ID);
    setNavigationStack([]);
    renderItems();
    renderBreadcrumbCallback();
    return;
  }

  setCurrentFolderId(targetFolderId);
  setNavigationStack(stack);
  renderItems();
  renderBreadcrumbCallback();
}

// Initialize history state on page load
export async function initializeHistoryState(renderItems: RenderCallback, renderBreadcrumbCallback: RenderCallback) {
  const hash = window.location.hash;

  if (hash.startsWith('#folder/')) {
    const folderId = hash.replace('#folder/', '');
    await restoreNavigationToFolder(folderId, renderItems, renderBreadcrumbCallback);
    const state = { folderId: currentFolderId, navigationStack: [...navigationStack] };
    history.replaceState(state, '', currentFolderId === ROOT_FOLDER_ID ? window.location.pathname : `#folder/${currentFolderId}`);
  } else {
    const state = { folderId: ROOT_FOLDER_ID, navigationStack: [] };
    history.replaceState(state, '', window.location.pathname);
  }
}
