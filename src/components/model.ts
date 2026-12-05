export interface ListRow {
  id: string;
  type: 'folder' | 'link' | 'inline';
  title: string;
  icon: string;
  url?: string;
  meta: string;
  html?: string;
  /** Stays in place: cannot be dragged (Raindrop's Unsorted, read-only collections). */
  pinned?: boolean;
}
export interface ListSection { id: string; rows: ListRow[] }
export interface SearchRowData {
  key: string;
  type: string;
  title: string;
  url: string;
  meta: string;
  itemId: string;
  parentTitle: string;
}
