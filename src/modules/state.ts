import type { UndoAction, PendingUndoAction } from '../types/data';
// ============================================
// STATE MANAGEMENT
// ============================================

// Root folder ID for "Other Bookmarks"
export const ROOT_FOLDER_ID = "2";

// Core data state - bookmarks are now fetched from Chrome API, not stored here
export let currentFolderId = ROOT_FOLDER_ID;
export let navigationStack: string[] = []; // Track folder navigation for breadcrumbs

// Editing state
export let deletingItemId: string | null = null;
export let deletingItemIds: string[] = []; // Track multiple items being deleted (for multi-select)

// Search state
export let isSearchMode = false;
export let searchQuery = '';
export let focusedItemIndex = -1;
export let originalSearchQuery = ''; // Store original user-typed query

// Multi-select state
export let selectedItemIds: Set<string> = new Set();
export let isBoxSelecting = false;
export let selectionBox = { startX: 0, startY: 0, currentX: 0, currentY: 0 };
export let selectionBoxElement: HTMLElement | null = null;

// Theme state
export const DEFAULT_THEME = 'frost';
export let currentTheme: string = DEFAULT_THEME;

// Context menu state
export let contextMenu: HTMLElement | null = null;
export let contextMenuItemId: string | null = null;
export let bodyContextMenu: HTMLElement | null = null;

// Drag and drop state (for reordering only)
export let draggedElement: HTMLElement | null = null;
export let draggedItemType: string | null = null;
export let isDragging = false;
export let draggedItemIds: string[] = [];
export let dropIndicator: HTMLElement | null = null;
export let dropPosition: string | null = null;
export let dropTargetElement: HTMLElement | null = null;

// Inline folder editing/creation state
export let inlineFolderMode: 'create' | 'rename' | null = null; // 'create' | 'rename' | null
export let inlineFolderTargetId: string | null = null;
export let inlineFolderParentId: string | null = null;
export let inlineFolderDraft = '';
export let inlineFolderSaving = false;
export let inlineFolderRenameUndoEnabled = true;

// Inline bookmark editing/creation state
export let inlineBookmarkMode: 'create' | 'edit' | null = null; // 'create' | 'edit' | null
export let inlineBookmarkTargetId: string | null = null;
export let inlineBookmarkParentId: string | null = null;
export let inlineBookmarkDraftUrl = '';
export let inlineBookmarkDraftTitle = '';
export let inlineBookmarkSaving = false;

// Performance flags
export let eventDelegationInitialized = false;

export let currentSearchId = 0;

// Undo stack for tracking deleted items
export let undoStack: UndoAction[] = [];
const MAX_UNDO_STACK = 20;
const UNDO_TIMEOUT = 10000; // 10 seconds

// ============================================
// STATE SETTERS
// ============================================

export function setCurrentFolderId(folderId: string) {
  currentFolderId = folderId;
}

export function setNavigationStack(stack: string[]) {
  navigationStack = stack;
}

export function setDeletingItemId(id: string | null) {
  deletingItemId = id;
}

export function setDeletingItemIds(ids: string[]) {
  deletingItemIds = ids;
}

export function setIsSearchMode(mode: boolean) {
  isSearchMode = mode;
}

export function setSearchQuery(query: string) {
  searchQuery = query;
}

export function setFocusedItemIndex(index: number) {
  focusedItemIndex = index;
}

export function setOriginalSearchQuery(query: string) {
  originalSearchQuery = query;
}

export function setIsBoxSelecting(selecting: boolean) {
  isBoxSelecting = selecting;
}

export function setSelectionBox(box: { startX: number; startY: number; currentX: number; currentY: number }) {
  selectionBox = box;
}

export function setSelectionBoxElement(element: HTMLElement | null) {
  selectionBoxElement = element;
}

export function setCurrentTheme(theme: string) {
  currentTheme = theme;
}

export function setContextMenu(menu: HTMLElement | null) {
  contextMenu = menu;
}

export function setContextMenuItemId(id: string | null) {
  contextMenuItemId = id;
}

export function setBodyContextMenu(menu: HTMLElement | null) {
  bodyContextMenu = menu;
}

export function setDraggedElement(element: HTMLElement | null) {
  draggedElement = element;
}

export function setDraggedItemType(type: string | null) {
  draggedItemType = type;
}

export function setIsDragging(dragging: boolean) {
  isDragging = dragging;
}

export function setDraggedItemIds(ids: string[]) {
  draggedItemIds = ids;
}

export function setDropIndicator(indicator: HTMLElement | null) {
  dropIndicator = indicator;
}

export function setDropPosition(position: string | null) {
  dropPosition = position;
}

export function setDropTargetElement(element: HTMLElement | null) {
  dropTargetElement = element;
}

export function setInlineFolderMode(mode: 'create' | 'rename' | null) {
  inlineFolderMode = mode;
}

export function setInlineFolderTargetId(id: string | null) {
  inlineFolderTargetId = id;
}

export function setInlineFolderParentId(parentId: string | null) {
  inlineFolderParentId = parentId;
}

export function setInlineFolderDraft(draft: string) {
  inlineFolderDraft = draft;
}

export function setInlineFolderSaving(flag: boolean) {
  inlineFolderSaving = flag;
}

export function setInlineFolderRenameUndoEnabled(enabled: boolean) {
  inlineFolderRenameUndoEnabled = enabled;
}

export function setInlineBookmarkMode(mode: 'create' | 'edit' | null) {
  inlineBookmarkMode = mode;
}

export function setInlineBookmarkTargetId(id: string | null) {
  inlineBookmarkTargetId = id;
}

export function setInlineBookmarkParentId(parentId: string | null) {
  inlineBookmarkParentId = parentId;
}

export function setInlineBookmarkDraftUrl(url: string) {
  inlineBookmarkDraftUrl = url;
}

export function setInlineBookmarkDraftTitle(title: string) {
  inlineBookmarkDraftTitle = title;
}

export function setInlineBookmarkSaving(flag: boolean) {
  inlineBookmarkSaving = flag;
}

export function setEventDelegationInitialized(initialized: boolean) {
  eventDelegationInitialized = initialized;
}

export function setCurrentSearchId(id: number) {
  currentSearchId = id;
}

// ============================================
// UNDO STACK MANAGEMENT
// ============================================

export function pushToUndoStack(action: PendingUndoAction) {
  // Add timestamp to track when action was added
  undoStack.push({ ...action, timestamp: Date.now() } as UndoAction);

  // Limit stack size
  if (undoStack.length > MAX_UNDO_STACK) {
    undoStack.shift();
  }
}

export function popFromUndoStack() {
  return undoStack.pop();
}

export function peekUndoStack() {
  return undoStack.length > 0 ? undoStack[undoStack.length - 1] : null;
}

export function isUndoExpired(action: UndoAction) {
  return Date.now() - action.timestamp > UNDO_TIMEOUT;
}

export function cleanExpiredUndoActions() {
  const now = Date.now();
  undoStack = undoStack.filter(action => now - action.timestamp <= UNDO_TIMEOUT);
}

// ============================================
// STATE HELPERS
// ============================================

export function clearSelectionState() {
  selectedItemIds.clear();
}

export function addToSelection(itemId: string) {
  selectedItemIds.add(itemId);
}

export function removeFromSelection(itemId: string) {
  selectedItemIds.delete(itemId);
}

export function hasSelection(itemId: string) {
  return selectedItemIds.has(itemId);
}

export function getSelectionSize() {
  return selectedItemIds.size;
}

export function getSelectedIdsArray() {
  return Array.from(selectedItemIds);
}

export function resetInlineFolderState() {
  inlineFolderMode = null;
  inlineFolderTargetId = null;
  inlineFolderParentId = null;
  inlineFolderDraft = '';
  inlineFolderSaving = false;
  inlineFolderRenameUndoEnabled = true;
}

export function resetInlineBookmarkState() {
  inlineBookmarkMode = null;
  inlineBookmarkTargetId = null;
  inlineBookmarkParentId = null;
  inlineBookmarkDraftUrl = '';
  inlineBookmarkDraftTitle = '';
  inlineBookmarkSaving = false;
}

// Keep the original deadline when an incomplete undo is retried.
export function requeueUndoAction(action: UndoAction) {
  if (!isUndoExpired(action)) { undoStack.push(action); if (undoStack.length > MAX_UNDO_STACK) undoStack.shift(); }
}
