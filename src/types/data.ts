export type Bookmark = chrome.bookmarks.BookmarkTreeNode;
export interface DeletedBookmark {
  id: string; parentId?: string; index?: number; title: string;
  url: string | null; children: DeletedBookmark[]; iconName?: string; restoredId?: string;
}
export interface OriginalLocation { id: string; originalParentId?: string; originalIndex?: number }
export type PendingUndoAction =
  | { type: 'delete'; items: DeletedBookmark[] }
  | { type: 'create'; items: { id: string; title: string }[] }
  | { type: 'edit'; items: { id: string; title: string; url: string | null }[] }
  | { type: 'move'; items: OriginalLocation[] }
  | { type: 'createFolderFromSelected'; folderId: string; originalItems: OriginalLocation[] };
export type UndoAction = PendingUndoAction & { timestamp: number };
export interface BookmarkSearchEntry {
  item: Bookmark; parentTitle: string; title: string; url: string; links: number; folders: number;
}
export interface BookmarkSnapshot {
  nodes: Map<string, Bookmark>; counts: Map<string, { links: number; folders: number }>;
  searchEntries: BookmarkSearchEntry[];
}
export interface UndoResult { success: boolean; message: string; restoredItemIds?: string[]; partial?: boolean }
