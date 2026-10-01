// ============================================
// IMPORT/EXPORT MODULE (Chrome Native Bookmarks)
// ============================================

import { currentFolderId, ROOT_FOLDER_ID, selectedItemIds } from './state';
import { escapeHtml, showExportNotification, showImportNotification, showNotification } from './utils';
import { getBookmarksStrict, createBookmark, createFolder } from './storage';

// Callbacks
let renderItemsCallback: (() => void | Promise<void>) | null = null;

export function setImportExportCallbacks(renderItems: () => void | Promise<void>) {
  renderItemsCallback = renderItems;
}

// ============================================
// EXPORT FUNCTIONS
// ============================================

// Export bookmarks to HTML file (Netscape Bookmark format)
export async function exportBookmarks() {
  const folderId = currentFolderId;
  const timestamp = Math.floor(Date.now() / 1000);

  const isInRoot = folderId === ROOT_FOLDER_ID;
  const currentFolder = isInRoot ? null : (await chrome.bookmarks.get(folderId))[0];
  if (!isInRoot && (!currentFolder || currentFolder.url)) throw new Error('Export folder is unavailable');
  const folderName = currentFolder ? currentFolder.title : 'Bookmarks Bar';

  let html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file.
     It will be read and overwritten.
     DO NOT EDIT! -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="${timestamp}" LAST_MODIFIED="${timestamp}"${isInRoot ? ' PERSONAL_TOOLBAR_FOLDER="true"' : ''}>${escapeHtml(folderName)}</H3>
    <DL><p>
`;

  html += await exportFolderContents(folderId, 2);

  html += `    </DL><p>
</DL><p>
`;

  // Create and download file
  const blob = new Blob([html], { type: 'text/html' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const date = new Date();
  const dateStr = `${date.getMonth() + 1}_${date.getDate()}_${String(date.getFullYear()).slice(-2)}`;
  const folderSlug = isInRoot ? '' : `_${folderName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  a.download = `bookmarks${folderSlug}_${dateStr}.html`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  showExportNotification(isInRoot ? null : folderName);
}

// Export folder contents recursively
export async function exportFolderContents(folderId: string, indentLevel: number) {
  const folderItems = await getBookmarksStrict(folderId);
  const indent = '    '.repeat(indentLevel);
  let html = '';

  for (const item of folderItems) {
    const timestamp = Math.floor(Date.now() / 1000);

    if (!item.url) {
      // It's a folder
      html += `${indent}<DT><H3 ADD_DATE="${timestamp}" LAST_MODIFIED="${timestamp}">${escapeHtml(item.title)}</H3>\n`;
      html += `${indent}<DL><p>\n`;
      html += await exportFolderContents(item.id, indentLevel + 1);
      html += `${indent}</DL><p>\n`;
    } else {
      // It's a link
      html += `${indent}<DT><A HREF="${escapeHtml(item.url)}" ADD_DATE="${timestamp}">${escapeHtml(item.title)}</A>\n`;
    }
  }

  return html;
}

// Export selected items
export async function exportSelectedItems() {
  const selectedIds = Array.from(selectedItemIds);

  if (selectedIds.length === 0) return;

  const selectedItems = [];
  for (const id of selectedIds) {
    const item = (await chrome.bookmarks.get(id))[0];
    if (!item) throw new Error('Selected export item is unavailable');
    selectedItems.push(item);
  }

  const selectedLinks = selectedItems.filter(item => item.url);
  const selectedFolders = selectedItems.filter(item => !item.url);

  const timestamp = Math.floor(Date.now() / 1000);

  let html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file.
     It will be read and overwritten.
     DO NOT EDIT! -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="${timestamp}" LAST_MODIFIED="${timestamp}">Selected Bookmarks</H3>
    <DL><p>
`;

  // Export selected folders (with their contents)
  for (const folder of selectedFolders) {
    html += `        <DT><H3 ADD_DATE="${timestamp}" LAST_MODIFIED="${timestamp}">${escapeHtml(folder.title)}</H3>\n`;
    html += `        <DL><p>\n`;
    html += await exportFolderContents(folder.id, 3);
    html += `        </DL><p>\n`;
  }

  // Export selected links
  for (const link of selectedLinks) {
    html += `        <DT><A HREF="${escapeHtml(link.url || '')}" ADD_DATE="${timestamp}">${escapeHtml(link.title)}</A>\n`;
  }

  html += `    </DL><p>
</DL><p>
`;

  // Create and download file
  const blob = new Blob([html], { type: 'text/html' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const date = new Date();
  const dateStr = `${date.getMonth() + 1}_${date.getDate()}_${String(date.getFullYear()).slice(-2)}`;
  a.download = `bookmarks_selected_${dateStr}.html`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  // Build notification message
  let notificationMsg = '';
  if (selectedFolders.length > 0 && selectedLinks.length > 0) {
    notificationMsg = `${selectedFolders.length} folder${selectedFolders.length > 1 ? 's' : ''} and ${selectedLinks.length} link${selectedLinks.length > 1 ? 's' : ''}`;
  } else if (selectedFolders.length > 0) {
    notificationMsg = `${selectedFolders.length} folder${selectedFolders.length > 1 ? 's' : ''}`;
  } else {
    notificationMsg = `${selectedLinks.length} link${selectedLinks.length > 1 ? 's' : ''}`;
  }
  showExportNotification(notificationMsg);
}

// ============================================
// IMPORT FUNCTIONS
// ============================================

// Handle import file selection
export async function handleImportFile(e: Event) {
  if (!(e.target instanceof HTMLInputElement)) return;
  const file = e.target.files?.[0];
  if (!file) return;
  const parentId = currentFolderId;

  e.target.value = '';

  try {
    const text = await file.text();
    const importedCount = await importBookmarks(text, parentId);
    showImportNotification(importedCount);
  } catch (error) {
    console.error('Error importing bookmarks:', error);
    showImportNotification(0, true);
  }
}

// Import bookmarks from HTML content
export async function importBookmarks(htmlContent: string, parentId = currentFolderId) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlContent, 'text/html');

  const mainDL = doc.querySelector('DL');
  if (!mainDL) {
    throw new Error('No bookmark data found');
  }

  let importedCount = 0;

  try {
    importedCount = await parseAndImportItems(mainDL, parentId);
  } finally {
    if (renderItemsCallback) await renderItemsCallback();
  }

  return importedCount;
}

// Parse DL element and import its contents
async function parseAndImportItems(dlElement: Element, parentId: string): Promise<number> {
  let count = 0;
  const dtElements = dlElement.querySelectorAll(':scope > DT');

  for (const dt of dtElements) {
    const h3 = dt.querySelector(':scope > H3');
    const a = dt.querySelector(':scope > A');

    if (h3) {
      // It's a folder
      const folderTitle = (h3.textContent || '').trim();

      const isBookmarksBar = h3.hasAttribute('PERSONAL_TOOLBAR_FOLDER');
      const sibling = dt.nextElementSibling;
      const nestedDL = dt.querySelector(':scope > DL') || (sibling?.tagName === 'DL' ? sibling : null);

      if (isBookmarksBar && nestedDL) {
        count += await parseAndImportItems(nestedDL, parentId);
      } else if (folderTitle) {
        const newFolder = await createFolder(parentId, folderTitle);

        if (!newFolder) throw new Error('Folder import failed; already imported items were retained');
        if (newFolder) {
          count++;

          if (nestedDL) {
            count += await parseAndImportItems(nestedDL, newFolder.id);
          }
        }
      }
    } else if (a) {
      // It's a link
      const url = a.getAttribute('HREF');
      const title = (a.textContent || '').trim();

      if (url && !/^\s*javascript:/i.test(url)) {
        const newLink = await createBookmark(parentId, title || url, url);

        if (!newLink) throw new Error('Bookmark import failed; already imported items were retained');
        if (newLink) {
          count++;
        }
      }
    }
  }

  return count;
}

// ============================================
// FILE INPUT HANDLER SETUP
// ============================================

export function initImportExport() {
  const importFileInput = document.getElementById('import-file-input');
  if (importFileInput) {
    importFileInput.addEventListener('change', handleImportFile);
  }

  // Listen for export events
  document.addEventListener('exportBookmarks', () => {
    void exportBookmarks().catch(error => { console.error(error); showNotification('Export failed'); });
  });

  document.addEventListener('exportSelected', () => {
    void exportSelectedItems().catch(error => { console.error(error); showNotification('Export failed'); });
  });
}
