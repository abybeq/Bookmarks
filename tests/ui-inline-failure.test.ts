import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createBookmark: vi.fn(), createFolder: vi.fn(), updateBookmark: vi.fn(),
  notification: vi.fn(), saveCreate: vi.fn(), breadcrumb: vi.fn(), getBookmarks: vi.fn(), saveEdit: vi.fn(async () => {})
}));
vi.mock('svelte', () => ({ mount: vi.fn(), flushSync: (callback: () => void) => callback() }));
vi.mock('../src/components/ListView.svelte', () => ({ default: {} }));
vi.mock('../src/components/model.svelte', () => ({ createListModel: () => ({sections: [], empty: false}) }));
vi.mock('../src/modules/navigation', () => ({ renderBreadcrumb: mocks.breadcrumb }));
vi.mock('../src/modules/storage', () => ({
  getBookmarks: mocks.getBookmarks, getFolderIconName: () => 'folder-closed',
  getFaviconHtml: () => '<span></span>', getLinkCountInFolder: async () => 0,
  getFolderDescendantCount: async () => 0, saveEditForUndo: mocks.saveEdit,
  createBookmark: mocks.createBookmark, createFolder: mocks.createFolder,
  updateBookmark: mocks.updateBookmark, saveCreateForUndo: mocks.saveCreate
}));
vi.mock('../src/modules/utils', () => ({
  prepareFolderIcons: vi.fn(async () => {}),
  DEFAULT_FOLDER_ICON:'folder-closed', showNotification:mocks.notification,
  escapeHtml:(value:string)=>value, getFolderIconSvg:()=>'<svg></svg>',
  normalizeUrl:(value:string)=>value.startsWith('https://')?value:`https://${value}`,
  getTitleFromUrl:()=> 'example.test', getBookmarkDisplayUrl:(url:string)=>url, isUrl:()=>true
}));

/** EventTarget exercises the actual Enter/input controller and delayed write path.
 * DOM reconciliation is mocked; native node/caret preservation belongs to Helium. */
class Input extends EventTarget {
  dataset: Record<string,string> = {};
  value = '';
  focus = vi.fn();
  select = vi.fn();
  enter() { const event=new Event('keydown'); Object.defineProperty(event,'key',{value:'Enter'}); this.dispatchEvent(event); }
}
let state: typeof import('../src/modules/state');
let render: typeof import('../src/modules/render');
let folderInput: Input, urlInput: Input, titleInput: Input;
let container: {dataset:Record<string,string>; querySelector:(selector:string)=>Input|{innerHTML:string};contains:()=>boolean};

beforeEach(async () => {
  vi.resetModules();vi.clearAllMocks();
  state=await import('../src/modules/state');
  folderInput=new Input(); folderInput.dataset={mode:'create',parentId:'2'};
  urlInput=new Input();titleInput=new Input();
  container={dataset:{inlineMode:'create',parentId:'2'},querySelector:selector=>selector==='.inline-bookmark-url'?urlInput:selector==='.inline-bookmark-title'?titleInput:{innerHTML:''},contains:()=>true};
  const grid={className:'',replaceChildren:vi.fn(),querySelector:(selector:string)=>{
    if(selector==='.inline-folder-input')return state.inlineFolderMode?folderInput:null;
    if(selector==='.inline-bookmark-item')return state.inlineBookmarkMode?container:null;
    return null;
  }};
  vi.stubGlobal('document',{getElementById:()=>grid});
  mocks.createFolder.mockResolvedValue(null);mocks.createBookmark.mockResolvedValue(null);mocks.updateBookmark.mockResolvedValue(null);mocks.getBookmarks.mockResolvedValue([]);
  render=await import('../src/modules/render');render.initRenderElements();
});

describe('failed inline writes preserve user drafts and allow retry', () => {
  it('restores raw bookmark fields after a refused create and retries with fresh handlers', async () => {
    state.setInlineBookmarkMode('create');state.setInlineBookmarkParentId('2');
    await render.renderItems();
    urlInput.value='  example.test/path  ';titleInput.value='  My draft  ';
    urlInput.enter();
    await vi.waitFor(()=>expect(state.inlineBookmarkMode).toBe('create'));
    expect(state.inlineBookmarkDraftUrl).toBe('  example.test/path  ');
    expect(state.inlineBookmarkDraftTitle).toBe('  My draft  ');
    expect(mocks.notification).toHaveBeenCalledWith('Could not save changes');
    // Wait for the failed attempt's render to reattach the retained input.
    await vi.waitFor(()=>expect(urlInput.focus).toHaveBeenCalledTimes(2));
    mocks.createBookmark.mockResolvedValueOnce({id:'new',title:'My draft',url:'https://example.test/path',parentId:'2'});
    urlInput.enter();
    await vi.waitFor(()=>expect(mocks.saveCreate).toHaveBeenCalledOnce());
    expect(mocks.createBookmark).toHaveBeenLastCalledWith('2','My draft','https://example.test/path');
    expect(state.inlineBookmarkMode).toBeNull();
  });

  it('restores folder title after refusal without trimming the editable draft', async () => {
    state.setInlineFolderMode('create');state.setInlineFolderParentId('2');await render.renderItems();
    folderInput.value='  Folder draft  ';folderInput.enter();
    await vi.waitFor(()=>expect(state.inlineFolderMode).toBe('create'));
    expect(state.inlineFolderDraft).toBe('  Folder draft  ');
    expect(state.inlineFolderParentId).toBe('2');expect(mocks.saveCreate).not.toHaveBeenCalled();
  });

  it('restores a failed rename with the original target and draft', async () => {
    mocks.getBookmarks.mockResolvedValue([{id:'folder',parentId:'2',title:'Original'}]);
    folderInput.dataset={mode:'rename',folderId:'folder',parentId:'2'};
    state.setInlineFolderMode('rename');state.setInlineFolderTargetId('folder');state.setInlineFolderParentId('2');
    await render.renderItems();folderInput.value='  Rename draft  ';folderInput.enter();
    await vi.waitFor(()=>expect(state.inlineFolderMode).toBe('rename'));
    expect(state.inlineFolderTargetId).toBe('folder');expect(state.inlineFolderDraft).toBe('  Rename draft  ');
    expect(mocks.saveEdit).toHaveBeenCalledWith('folder');expect(mocks.updateBookmark).toHaveBeenCalledWith('folder','Rename draft');
  });

  it('restores both raw fields and target after a failed existing bookmark edit', async () => {
    mocks.getBookmarks.mockResolvedValue([{id:'bookmark',parentId:'2',title:'Original',url:'https://original.test'}]);
    container.dataset={inlineMode:'edit',bookmarkId:'bookmark',parentId:'2'};
    state.setInlineBookmarkMode('edit');state.setInlineBookmarkTargetId('bookmark');state.setInlineBookmarkParentId('2');
    await render.renderItems();urlInput.value='  edited.test/path  ';titleInput.value='  Edited draft  ';titleInput.enter();
    await vi.waitFor(()=>expect(state.inlineBookmarkMode).toBe('edit'));
    expect(state.inlineBookmarkTargetId).toBe('bookmark');expect(state.inlineBookmarkDraftUrl).toBe('  edited.test/path  ');
    expect(state.inlineBookmarkDraftTitle).toBe('  Edited draft  ');expect(mocks.updateBookmark).toHaveBeenCalledWith('bookmark','Edited draft','https://edited.test/path');
  });

  it('does not reopen a failed old folder draft after navigation to another folder', async () => {
    let resolve!:(node:null)=>void;
    mocks.createFolder.mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));
    state.setInlineFolderMode('create');state.setInlineFolderParentId('2');await render.renderItems();
    folderInput.value='Old';folderInput.enter();await vi.waitFor(()=>expect(mocks.createFolder).toHaveBeenCalledOnce());
    state.setCurrentFolderId('another');resolve(null);
    await vi.waitFor(()=>expect(mocks.notification).toHaveBeenCalled());
    expect(state.inlineFolderMode).toBeNull();expect(state.inlineFolderDraft).toBe('');
  });

  it('does not overwrite a newer bookmark draft when an old folder save finally fails', async () => {
    let resolve!:(node:null)=>void;
    mocks.createFolder.mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));
    state.setInlineFolderMode('create');state.setInlineFolderParentId('2');await render.renderItems();
    folderInput.value='Old';folderInput.enter();await vi.waitFor(()=>expect(mocks.createFolder).toHaveBeenCalledOnce());
    state.setInlineBookmarkMode('create');state.setInlineBookmarkParentId('2');state.setInlineBookmarkDraftTitle('New draft');
    await render.renderItems();resolve(null);
    await vi.waitFor(()=>expect(mocks.notification).toHaveBeenCalled());
    expect(state.inlineBookmarkMode).toBe('create');expect(state.inlineBookmarkDraftTitle).toBe('New draft');
    expect(state.inlineFolderMode).toBeNull();
  });
});
