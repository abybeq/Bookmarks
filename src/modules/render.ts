import { mount, flushSync } from 'svelte';
import ListView from '../components/ListView.svelte';
import { createListModel } from '../components/model.svelte';
import type { ListRow, ListSection } from '../components/model';
type BookmarkNode = chrome.bookmarks.BookmarkTreeNode;
// ============================================
// RENDER MODULE (Chrome Native Bookmarks)
// ============================================

import {
  ROOT_FOLDER_ID, currentFolderId, isSearchMode, inlineFolderMode, inlineFolderTargetId, inlineFolderParentId,
  inlineFolderDraft, inlineFolderSaving, inlineFolderRenameUndoEnabled,
  setInlineFolderDraft, setInlineFolderSaving, setInlineFolderMode, setInlineFolderTargetId,
  setInlineFolderParentId, setInlineFolderRenameUndoEnabled,
  resetInlineFolderState, inlineBookmarkMode, inlineBookmarkTargetId, inlineBookmarkParentId,
  inlineBookmarkDraftUrl, inlineBookmarkDraftTitle, inlineBookmarkSaving,
  setInlineBookmarkDraftUrl, setInlineBookmarkDraftTitle, setInlineBookmarkSaving,
  setInlineBookmarkMode, setInlineBookmarkTargetId, setInlineBookmarkParentId,
  resetInlineBookmarkState
} from './state';
import {
  DEFAULT_FOLDER_ICON, showNotification, escapeHtml, getFolderIconSvg, prepareFolderIcons, normalizeUrl, getTitleFromUrl, getBookmarkDisplayUrl, isUrl
} from './utils';
import {
  getFaviconHtml, getBookmarks, createBookmark, createFolder, updateBookmark,
  getLinkCountInFolder, getFolderDescendantCount, saveCreateForUndo,
  saveEditForUndo, getFolderIconName
} from './storage';
import { renderBreadcrumb } from './navigation';
import { isRaindropFolder, isRaindropUnsorted, isPinnedFolder, getRaindropStatus } from './raindrop';

// DOM elements
let itemsGrid: HTMLElement | null = null;
let listMounted = false;
let inlineDraftGeneration = 0;
const listModel = createListModel();
function applyList(sections: ListSection[], empty: boolean) {
  if (!itemsGrid) return;
  // An unchanged inline draft retains its DOM and event handlers through external
  // bookmark refreshes. Its live value is owned by the input controller.
  const existingInline = new Map(listModel.sections.flatMap(section => section.rows)
    .filter(row => row.type === 'inline').map(row => [row.id, row.html]));
  for (const section of sections) for (const row of section.rows) {
    if (row.type === 'inline' && existingInline.has(row.id)) row.html = existingInline.get(row.id);
  }
  flushSync(() => {
    listModel.empty = empty;
    listModel.sections = sections;
    if (!listMounted) {
      itemsGrid!.replaceChildren();
      mount(ListView, { target: itemsGrid!, props: { model: listModel } });
      listMounted = true;
    }
  });
}

// Initialize render DOM elements
export function initRenderElements() {
  itemsGrid = document.getElementById('items-grid');
}

// ============================================
// MAIN RENDER FUNCTION
// ============================================

let renderVersion = 0;

export async function renderItems() {
  const version = ++renderVersion;
  const folderId = currentFolderId;
  const isCurrent = () => version === renderVersion && folderId === currentFolderId && !isSearchMode;
  // Coalesce synchronous refresh requests before reading browser data.
  await Promise.resolve();
  if (!isCurrent()) return;
  let bookmarks = await getBookmarks(folderId);
  if (!isCurrent()) return;

  // Raindrop's Unsorted is pinned first in the synced group. Keeping it first in
  // the browser too makes "drop after Unsorted" land at the top of the group.
  const unsortedId = getRaindropStatus().connected ? getRaindropStatus().unsortedFolderId : undefined;
  if (folderId === ROOT_FOLDER_ID && unsortedId && bookmarks[0]?.id !== unsortedId && bookmarks.some(item => item.id === unsortedId)) {
    await chrome.bookmarks.move(unsortedId, { parentId: ROOT_FOLDER_ID, index: 0 }).catch(() => {});
    bookmarks = await getBookmarks(folderId);
    if (!isCurrent()) return;
  }

  // Separate folders and links based on url property
  const folders = bookmarks.filter(item => !item.url);
  const links = bookmarks.filter(item => item.url);

  await renderListView(folders, links, isCurrent);
}

// ============================================
// LIST VIEW RENDERING
// ============================================

export async function renderListView(folders: BookmarkNode[], links: BookmarkNode[], isCurrent = () => true) {
  // `folders` is reassigned below when the root splits off its synced group.
  itemsGrid ??= document.getElementById('items-grid');
  if (!itemsGrid || !isCurrent()) return;
  const folderId = currentFolderId;
  const iconsReady = prepareFolderIcons([...folders.map(item => getFolderIconName(item.id)), getFolderIconName(folderId)]);
  const createFolderActive = inlineFolderMode === 'create' && inlineFolderParentId === folderId;
  const createBookmarkActive = inlineBookmarkMode === 'create' && inlineBookmarkParentId === folderId;
  const renameId = inlineFolderMode === 'rename' ? inlineFolderTargetId : null;
  const editId = inlineBookmarkMode === 'edit' ? inlineBookmarkTargetId : null;
  const empty = folderId === ROOT_FOLDER_ID && !folders.length && !links.length && !createFolderActive && !createBookmarkActive;
  const sections: ListSection[] = [];
  // At the root, folders synced with Raindrop form their own group above the
  // others, with Unsorted first. Dragging between the groups links or unlinks.
  const atRoot = folderId === ROOT_FOLDER_ID;
  const syncedFolders = atRoot ? folders.filter(item => isRaindropFolder(item.id))
    .sort((a, b) => Number(isRaindropUnsorted(b.id)) - Number(isRaindropUnsorted(a.id))) : [];
  if (syncedFolders.length) folders = folders.filter(item => !isRaindropFolder(item.id));
  const folderRow = async (item: BookmarkNode): Promise<ListRow> => {
    const [nestedCount, linkCount] = await Promise.all([getFolderDescendantCount(item.id), getLinkCountInFolder(item.id), iconsReady]);
    return { id: item.id, type: 'folder' as const, title: item.title, pinned: atRoot && isPinnedFolder(item.id),
      icon: getFolderIconSvg(getFolderIconName(item.id)), meta: nestedCount > 0 ? `${nestedCount} ⋅ ${linkCount}` : `${linkCount}` };
  };
  if (!empty && syncedFolders.length) {
    sections.push({ id: 'synced', rows: await Promise.all(syncedFolders.map(item =>
      renameId === item.id && !isPinnedFolder(item.id) ? iconsReady.then(() => ({
        id: `inline:folder:${item.id}`, type: 'inline' as const, title: '', icon: '', meta: '',
        html: renderInlineFolderInput({ mode: 'rename', value: inlineFolderDraft, folderId: item.id })
      })) : folderRow(item))) });
  }
  if (!empty && (folders.length || createFolderActive)) {
    const rows: ListRow[] = await Promise.all(folders.map(async item => {
      if (renameId === item.id) {
        await iconsReady;
        return {
        id: `inline:folder:${item.id}`, type: 'inline' as const, title: '', icon: '', meta: '',
        html: renderInlineFolderInput({ mode: 'rename', value: inlineFolderDraft, folderId: item.id })
        };
      }
      return folderRow(item);
    }));
    if (createFolderActive) rows.push({ id: `inline:folder:create:${folderId}`, type: 'inline', title: '', icon: '', meta: '',
      html: renderInlineFolderInput({ mode: 'create', value: inlineFolderDraft }) });
    sections.push({ id: 'folders', rows });
  }
  await iconsReady;
  if (!isCurrent()) return;
  if (!empty && (links.length || createBookmarkActive || editId)) {
    const rows: ListRow[] = links.map(item => editId === item.id ? {
      id: `inline:bookmark:${item.id}`, type: 'inline', title: '', icon: '', meta: '',
      html: renderInlineBookmarkInput({ mode: 'edit', urlValue: inlineBookmarkDraftUrl,
        titleValue: inlineBookmarkDraftTitle, bookmarkId: item.id, parentId: item.parentId })
    } : { id: item.id, type: 'link', title: item.title, url: item.url!,
      icon: getFaviconHtml(item.url!), meta: getBookmarkDisplayUrl(item.url!) });
    if (createBookmarkActive) rows.push({ id: `inline:bookmark:create:${folderId}`, type: 'inline', title: '', icon: '', meta: '',
      html: renderInlineBookmarkInput({ mode: 'create', urlValue: inlineBookmarkDraftUrl,
        titleValue: inlineBookmarkDraftTitle, parentId: inlineBookmarkParentId || folderId }) });
    sections.push({ id: 'links', rows });
  }
  if (!isCurrent()) return;
  itemsGrid.className = empty ? 'list-view empty-state-container' : 'list-view';
  applyList(sections, empty);
  attachInlineFolderInputHandlers();
  attachInlineBookmarkInputHandlers();
}

function renderInlineFolderInput({ mode, value = '', folderId = '' }: { mode: string; value?: string; folderId?: string }) {
  const parentId = inlineFolderParentId || currentFolderId;
  const safeValue = escapeHtml(value);
  return `
    <div class="list-item inline-folder-item" data-inline-mode="${mode}" ${folderId ? `data-folder-id="${folderId}"` : ''}>
      <div class="list-item-icon">
        ${getFolderIconSvg(folderId ? getFolderIconName(folderId) : DEFAULT_FOLDER_ICON)}
      </div>
      <input
        type="text"
        class="inline-folder-input"
        placeholder="New folder"
        value="${safeValue}"
        data-mode="${mode}"
        data-parent-id="${parentId}"
        ${folderId ? `data-folder-id="${folderId}"` : ''}
      >
    </div>
  `;
}

async function commitInlineFolderCreate(title: string, parentId: string) {
  const folder = await createFolder(parentId, title);
  if (!folder) throw new Error('Folder creation failed');
  saveCreateForUndo(folder);
}

async function commitInlineFolderRename(folderId: string, newTitle: string, undoEnabled = true) {
  if (undoEnabled) await saveEditForUndo(folderId);
  const result = await updateBookmark(folderId, newTitle);
  if (!result) throw new Error('Folder rename failed');
}

function attachInlineFolderInputHandlers() {
  if (!itemsGrid) return;
  const input = itemsGrid.querySelector<HTMLInputElement>('.inline-folder-input');
  if (!input) return;
  if (input.dataset.inlineBound === 'true') return;
  input.dataset.inlineBound = 'true';
  const draftGeneration = ++inlineDraftGeneration;

  input.focus();
  input.select();

  const mode = input.dataset.mode;
  const folderId = input.dataset.folderId || null;
  const parentId = input.dataset.parentId || currentFolderId;
  let settled = false;

  const cleanup = () => {
    input.removeEventListener('keydown', onKeyDown);
    input.removeEventListener('blur', onBlur);
    input.removeEventListener('input', onInput);
  };

  const finish = async (shouldSave: boolean) => {
    if (settled || inlineFolderSaving) return;
    settled = true;
    setInlineFolderSaving(true);
    cleanup();

    const draft = input.value;
    const value = draft.trim();
    const capturedMode = mode;
    const capturedFolderId = folderId;
    const capturedParentId = parentId;
    const capturedRenameUndoEnabled = inlineFolderRenameUndoEnabled;

    // Clear inline UI before any async work to avoid duplicate renders
    resetInlineFolderState();

    try {
      if (shouldSave && value) {
        if (capturedMode === 'create') {
          await commitInlineFolderCreate(value, capturedParentId);
        } else if (capturedMode === 'rename' && capturedFolderId) {
          await commitInlineFolderRename(capturedFolderId, value, capturedRenameUndoEnabled);
        }
      }
    } catch (error) {
      console.error('Could not save bookmark:', error);
      if (draftGeneration === inlineDraftGeneration && currentFolderId === capturedParentId &&
          !inlineFolderMode && !inlineBookmarkMode) {
        setInlineFolderMode(capturedMode === 'rename' ? 'rename' : 'create');
        setInlineFolderTargetId(capturedFolderId);
        setInlineFolderParentId(capturedParentId);
        setInlineFolderDraft(draft);
        setInlineFolderRenameUndoEnabled(capturedRenameUndoEnabled);
        // A retained keyed input needs fresh handlers after its failed attempt.
        input.dataset.inlineBound = 'false';
      }
      showNotification('Could not save changes');
    } finally {
      if (draftGeneration === inlineDraftGeneration) setInlineFolderSaving(false);
      renderItems();
      // Ensure breadcrumb is rendered after creating first item
      renderBreadcrumb();
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  };

  const onBlur = () => finish(true);
  const onInput = () => setInlineFolderDraft(input.value);

  input.addEventListener('keydown', onKeyDown);
  input.addEventListener('blur', onBlur);
  input.addEventListener('input', onInput);
}

function renderInlineBookmarkInput({ mode, urlValue = '', titleValue = '', bookmarkId = '', parentId = currentFolderId }: { mode: string; urlValue?: string; titleValue?: string; bookmarkId?: string; parentId?: string }) {
  const iconHtml = getInlineBookmarkIconHtml(urlValue);
  return `
    <div class="list-item inline-bookmark-item" data-inline-mode="${mode}" data-parent-id="${parentId}" ${bookmarkId ? `data-bookmark-id="${bookmarkId}"` : ''}>
      <div class="list-item-icon">
        ${iconHtml}
      </div>
      <div class="inline-bookmark-fields">
        <input
          type="text"
          class="inline-bookmark-input inline-bookmark-url"
          placeholder="Address"
          value="${escapeHtml(urlValue)}"
          data-field="url"
        >
        <div class="inline-bookmark-divider" aria-hidden="true"></div>
        <input
          type="text"
          class="inline-bookmark-input inline-bookmark-title"
          placeholder="Name"
          value="${escapeHtml(titleValue)}"
          data-field="title"
        >
      </div>
    </div>
  `;
}

function getInlineBookmarkIconHtml(urlValue = '') {
  const trimmed = (urlValue || '').trim();
  if (trimmed && isUrl(trimmed)) {
    const normalized = normalizeUrl(trimmed);
    return `<span class="inline-bookmark-favicon">${getFaviconHtml(normalized)}</span>`;
  }
  return `<span class="inline-bookmark-favicon">${getFaviconHtml('')}</span>`;
}

async function commitInlineBookmarkCreate(url: string, title: string, parentId: string) {
  const bookmark = await createBookmark(parentId, title, url);
  if (!bookmark) throw new Error('Bookmark creation failed');
  saveCreateForUndo(bookmark);
}

async function commitInlineBookmarkEdit(bookmarkId: string, url: string, title: string) {
  await saveEditForUndo(bookmarkId);
  const result = await updateBookmark(bookmarkId, title, url);
  if (!result) throw new Error('Bookmark update failed');
}

function attachInlineBookmarkInputHandlers() {
  if (!itemsGrid) return;
  const container = itemsGrid.querySelector<HTMLElement>('.inline-bookmark-item');
  if (!container) return;
  if (container.dataset.inlineBound === 'true') return;
  container.dataset.inlineBound = 'true';
  const draftGeneration = ++inlineDraftGeneration;

  const urlInput = container.querySelector<HTMLInputElement>('.inline-bookmark-url');
  const titleInput = container.querySelector<HTMLInputElement>('.inline-bookmark-title');
  const iconImg = container.querySelector<HTMLElement>('.inline-bookmark-favicon');
  const mode = container.dataset.inlineMode;
  const bookmarkId = container.dataset.bookmarkId || null;
  const parentId = container.dataset.parentId || currentFolderId;
  let settled = false;

  const inputs = [urlInput, titleInput].filter((input): input is HTMLInputElement => input !== null);

  // When editing, focus on title (name) field; when creating, focus on URL field
  if (mode === 'edit' && titleInput) {
    titleInput.focus();
    titleInput.select();
  } else if (urlInput) {
    urlInput.focus();
    urlInput.select();
  } else if (titleInput) {
    titleInput.focus();
    titleInput.select();
  }

  const cleanup = () => {
    inputs.forEach(input => {
      input.removeEventListener('keydown', onKeyDown);
      input.removeEventListener('blur', onBlur);
      input.removeEventListener('input', onInput);
    });
  };

  const finish = async (shouldSave: boolean) => {
    if (settled || inlineBookmarkSaving) return;
    settled = true;
    setInlineBookmarkSaving(true);
    cleanup();

    const draftUrl = urlInput?.value || '';
    const draftTitle = titleInput?.value || '';
    const rawUrl = draftUrl.trim();
    const rawTitle = draftTitle.trim();
    const capturedMode = mode;
    const capturedBookmarkId = bookmarkId;
    const capturedParentId = parentId;

    resetInlineBookmarkState();

    try {
      if (shouldSave) {
        if (!rawUrl) return;
        const normalized = normalizeUrl(rawUrl);
        const finalTitle = rawTitle || getTitleFromUrl(normalized);
        if (capturedMode === 'create') {
          await commitInlineBookmarkCreate(normalized, finalTitle, capturedParentId);
        } else if (capturedMode === 'edit' && capturedBookmarkId) {
          await commitInlineBookmarkEdit(capturedBookmarkId, normalized, finalTitle);
        }
      }
    } catch (error) {
      console.error('Could not save bookmark:', error);
      if (draftGeneration === inlineDraftGeneration && currentFolderId === capturedParentId &&
          !inlineFolderMode && !inlineBookmarkMode) {
        setInlineBookmarkMode(capturedMode === 'edit' ? 'edit' : 'create');
        setInlineBookmarkTargetId(capturedBookmarkId);
        setInlineBookmarkParentId(capturedParentId);
        setInlineBookmarkDraftUrl(draftUrl);
        setInlineBookmarkDraftTitle(draftTitle);
        container.dataset.inlineBound = 'false';
      }
      showNotification('Could not save changes');
    } finally {
      if (draftGeneration === inlineDraftGeneration) setInlineBookmarkSaving(false);
      renderItems();
      // Ensure breadcrumb is rendered after creating first item
      renderBreadcrumb();
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Tab' && mode === 'edit' && inputs.length > 1) {
      e.preventDefault();
      const currentIndex = inputs.indexOf(e.currentTarget as HTMLInputElement);
      const direction = e.shiftKey ? -1 : 1;
      const nextIndex = (currentIndex + direction + inputs.length) % inputs.length;
      inputs[nextIndex].focus({ preventScroll: true });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  };

  const onBlur = () => {
    setTimeout(() => {
      if (!container.contains(document.activeElement)) {
        finish(true);
      }
    }, 0);
  };

  const onInput = () => {
    setInlineBookmarkDraftUrl(urlInput ? urlInput.value : '');
    setInlineBookmarkDraftTitle(titleInput ? titleInput.value : '');
    if (iconImg && urlInput) {
      updateInlineBookmarkFavicon(iconImg, urlInput.value);
    }
  };

  inputs.forEach(input => {
    input.addEventListener('keydown', onKeyDown);
    input.addEventListener('blur', onBlur);
    input.addEventListener('input', onInput);
  });

  // Initialize icon based on any prefilled value
  if (iconImg && urlInput) {
    updateInlineBookmarkFavicon(iconImg, urlInput.value);
  }
}

function updateInlineBookmarkFavicon(iconImg: HTMLElement, urlValue = '') {
  if (!iconImg) return;
  const trimmed = (urlValue || '').trim();
  if (trimmed && isUrl(trimmed)) {
    const normalized = normalizeUrl(trimmed);
    iconImg.innerHTML = getFaviconHtml(normalized);
  } else {
    iconImg.innerHTML = getFaviconHtml('');
  }
}
