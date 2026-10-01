import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bookmark } from '../src/types/data';

function event() { const listeners: ((...args: unknown[]) => void)[] = []; return { addListener: vi.fn((fn: (...args: unknown[]) => void) => listeners.push(fn)), emit: () => listeners.forEach(fn => fn()) }; }
let nodes: Map<string, Bookmark>;
let nextId: number;
let failDelete: Set<string>, failMove: Set<string>, failUpdate: Set<string>;
const bookmarkEvents = {onCreated:event(),onRemoved:event(),onChanged:event(),onMoved:event(),onChildrenReordered:event(),onImportEnded:event()};
const getChildren = vi.fn(async (id: string) => [...nodes.values()].filter(n => n.parentId === id).sort((a,b) => (a.index ?? 0) - (b.index ?? 0)).map(n => ({...n})));
const get = vi.fn(async (id: string) => { const n = nodes.get(id); if (!n) throw new Error('missing'); return [{...n}]; });
const getTree = vi.fn(async () => {
  function tree(node: Bookmark): Bookmark { return {...node, ...(!node.url ? {children: [...nodes.values()].filter(n => n.parentId === node.id).map(tree)} : {})}; }
  return [tree(nodes.get('0')!)];
});
const create = vi.fn(async (details: chrome.bookmarks.CreateDetails) => {
  if (details.parentId && !nodes.has(details.parentId)) throw new Error('missing parent');
  const node: Bookmark = {id:String(nextId++),title:details.title || '',parentId:details.parentId || '2',index:details.index || 0,...(details.url ? {url:details.url}: {})}; nodes.set(node.id,node); bookmarkEvents.onCreated.emit(); return {...node};
});
const remove = vi.fn(async (id:string) => { if (failDelete.has(id)) throw new Error('denied'); if ([...nodes.values()].some(n => n.parentId === id)) throw new Error('not empty'); nodes.delete(id); bookmarkEvents.onRemoved.emit(); });
const removeTree = vi.fn(async (id:string) => { if (failDelete.has(id)) throw new Error('denied'); const ids = new Set([id]); let changed=true; while(changed) { changed=false; for(const n of nodes.values()) if(n.parentId && ids.has(n.parentId) && !ids.has(n.id)) {ids.add(n.id); changed=true;} } ids.forEach(id => nodes.delete(id)); bookmarkEvents.onRemoved.emit(); });
const update = vi.fn(async (id:string, changes: chrome.bookmarks.UpdateChanges) => { if(failUpdate.has(id)) throw new Error('denied'); const node=nodes.get(id); if(!node) throw new Error('missing'); Object.assign(node,changes); bookmarkEvents.onChanged.emit(); return {...node}; });
const move = vi.fn(async (id:string, destination: chrome.bookmarks.MoveDestination) => { if(failMove.has(id)) throw new Error('denied'); const node=nodes.get(id); if(!node) throw new Error('missing'); Object.assign(node,destination); bookmarkEvents.onMoved.emit(); return {...node}; });
let stored: Record<string,unknown>;
const storageGet = vi.fn(async (key:string) => ({[key]:stored[key]}));
const storageSet = vi.fn(async (value:Record<string,unknown>) => {Object.assign(stored,value);});
let storage: typeof import('../src/modules/storage');
let state: typeof import('../src/modules/state');
beforeEach(async () => {
  vi.resetModules(); vi.clearAllMocks();
  nodes=new Map([['0',{id:'0',title:''}],['2',{id:'2',title:'Other Bookmarks',parentId:'0'}],['10',{id:'10',title:'A',url:'https://a.test',parentId:'2',index:0}],['11',{id:'11',title:'B',url:'https://b.test',parentId:'2',index:1}]]);
  nextId=100; stored={}; failDelete=new Set();failMove=new Set();failUpdate=new Set();
  vi.stubGlobal('chrome',{bookmarks:{get,getChildren,getTree,create,remove,removeTree,update,move,...bookmarkEvents}, storage:{local:{get:storageGet,set:storageSet,remove:vi.fn()},onChanged:event()},runtime:{getURL:(s:string)=>s}});
  vi.stubGlobal('navigator', {});
  storage=await import('../src/modules/storage');state=await import('../src/modules/state');
});
describe('browser writes and undo', () => {
  it('records only actually deleted members of a failed batch', async () => {
    await storage.saveForUndo(['10','11']); expect(storage.canUndo()).toBe(false);
    failDelete.add('11'); expect(await storage.deleteBookmark('10')).toBe(true); expect(await storage.deleteBookmark('11')).toBe(false);
    const action=state.peekUndoStack(); expect(action?.type).toBe('delete'); if(action?.type==='delete')expect(action.items.map(n=>n.id)).toEqual(['10']);
    const result=await storage.performUndo();expect(result.success).toBe(true);expect([...nodes.values()].filter(n=>n.title==='A')).toHaveLength(1);expect(nodes.get('11')?.title).toBe('B');
  });
  it('does not offer undo for a refused or unchanged edit', async () => {
    await storage.saveEditForUndo('10');failUpdate.add('10');expect(await storage.updateBookmark('10','Changed')).toBeNull();expect(storage.canUndo()).toBe(false);
    failUpdate.clear();await storage.saveEditForUndo('10');await storage.updateBookmark('10','A');expect(storage.canUndo()).toBe(false);
    await storage.saveEditForUndo('10');await storage.updateBookmark('10','Changed');expect(storage.canUndo()).toBe(true);await storage.performUndo();expect(nodes.get('10')?.title).toBe('A');
  });
  it('records only successfully moved items and retains failed undo members for retry', async () => {
    nodes.set('20',{id:'20',title:'Folder',parentId:'2',index:2}); await storage.saveMoveForUndo(['10','11']);failMove.add('11');
    expect(await storage.moveBookmark('10',{parentId:'20',index:0})).not.toBeNull();expect(await storage.moveBookmark('11',{parentId:'20',index:1})).toBeNull();
    failMove.add('10');const failed=await storage.performUndo();expect(failed.success).toBe(false);expect(failed.partial).toBe(true);expect(storage.canUndo()).toBe(true);
    failMove.clear();expect((await storage.performUndo()).success).toBe(true);expect(nodes.get('10')?.parentId).toBe('2');
  });
  it('never removes a grouped folder while a child cannot be moved back', async () => {
    nodes.set('20',{id:'20',title:'Selected',parentId:'2',index:2});nodes.get('10')!.parentId='20';nodes.get('11')!.parentId='20';
    await storage.saveCreateFolderFromSelectedForUndo('20',[{id:'10',originalParentId:'2',originalIndex:0},{id:'11',originalParentId:'2',originalIndex:1}]);
    failMove.add('11');const partial=await storage.performUndo();expect(partial.partial).toBe(true);expect(nodes.has('20')).toBe(true);expect(nodes.get('11')?.parentId).toBe('20');expect(removeTree).not.toHaveBeenCalled();
    failMove.clear();expect((await storage.performUndo()).success).toBe(true);expect(nodes.has('20')).toBe(false);expect(nodes.get('11')?.parentId).toBe('2');
  });
  it('restores saved custom folder icons to new IDs throughout a deleted subtree', async () => {
    nodes.set('20',{id:'20',title:'Outer',parentId:'2',index:2});nodes.set('21',{id:'21',title:'Inner',parentId:'20',index:0});stored.folderIcons={'20':'cat','21':'star'};await storage.loadFolderIcons();
    await storage.saveForUndo(['20']);await storage.deleteBookmark('20');const result=await storage.performUndo();expect(result.success).toBe(true);
    const outer=[...nodes.values()].find(n=>n.title==='Outer')!,inner=[...nodes.values()].find(n=>n.title==='Inner')!;
    expect(storage.getFolderIconName(outer.id)).toBe('cat');expect(storage.getFolderIconName(inner.id)).toBe('star');
  });
  it('keeps undo for a deleted child when the selected parent deletion fails', async () => {
    nodes.set('20',{id:'20',title:'Parent',parentId:'2',index:2});nodes.get('10')!.parentId='20';
    await storage.saveForUndo(['20','10']);failDelete.add('20');await storage.deleteBookmark('20');await storage.deleteBookmark('10');
    const action=state.peekUndoStack();if(action?.type==='delete')expect(action.items.map(n=>n.id)).toEqual(['10']);
    expect((await storage.performUndo()).success).toBe(true);expect([...nodes.values()].filter(n=>n.title==='A')).toHaveLength(1);
  });
  it('does not duplicate a restored parent when a child restoration is retried', async () => {
    nodes.set('20',{id:'20',title:'Parent',parentId:'2',index:2});nodes.get('10')!.parentId='20';
    await storage.saveForUndo(['20']);await storage.deleteBookmark('20');
    const implementation=create.getMockImplementation()!;create.mockImplementation(async details=>{if(details.title==='A')throw new Error('temporary');return implementation(details);});
    expect((await storage.performUndo()).partial).toBe(true);expect([...nodes.values()].filter(n=>n.title==='Parent')).toHaveLength(1);
    create.mockImplementation(implementation);expect((await storage.performUndo()).success).toBe(true);expect([...nodes.values()].filter(n=>n.title==='Parent')).toHaveLength(1);expect([...nodes.values()].filter(n=>n.title==='A')).toHaveLength(1);
  });
  it('stops sibling restoration after an earlier failed create and retries in original order', async () => {
    nodes.set('12',{id:'12',title:'C',url:'https://c.test',parentId:'2',index:2});
    await storage.saveForUndo(['10','11']);await storage.deleteBookmark('10');await storage.deleteBookmark('11');nodes.get('12')!.index=0;
    const previous=create.getMockImplementation()!;
    let failFirst=true;
    create.mockImplementation(async details=>{
      if(details.title==='A' && failFirst){failFirst=false;throw new Error('temporary');}
      const siblings=await getChildren(details.parentId!);
      const created=await previous(details);siblings.splice(details.index ?? siblings.length,0,created);
      siblings.forEach((n,index)=>{nodes.get(n.id)!.index=index;});return {...nodes.get(created.id)!};
    });
    expect((await storage.performUndo()).partial).toBe(true);expect([...nodes.values()].some(n=>n.title==='B')).toBe(false);
    expect((await storage.performUndo()).success).toBe(true);expect((await getChildren('2')).map(n=>n.title)).toEqual(['A','B','C']);create.mockImplementation(previous);
  });
  it('stops subtree restoration after a failed child while retaining the created parent for retry', async () => {
    nodes.set('20',{id:'20',title:'Parent',parentId:'2',index:2});nodes.get('10')!.parentId='20';nodes.get('11')!.parentId='20';
    await storage.saveForUndo(['20']);await storage.deleteBookmark('20');const previous=create.getMockImplementation()!;let failFirst=true;
    create.mockImplementation(async details=>{if(details.title==='A' && failFirst){failFirst=false;throw new Error('temporary');}return previous(details);});
    expect((await storage.performUndo()).partial).toBe(true);expect([...nodes.values()].filter(n=>n.title==='Parent')).toHaveLength(1);expect([...nodes.values()].some(n=>n.title==='B')).toBe(false);
    expect((await storage.performUndo()).success).toBe(true);const parent=[...nodes.values()].find(n=>n.title==='Parent')!;expect((await getChildren(parent.id)).map(n=>n.title)).toEqual(['A','B']);expect([...nodes.values()].filter(n=>n.title==='Parent')).toHaveLength(1);create.mockImplementation(previous);
  });
  it('expires undo after ten seconds and caps stack at twenty actions', async () => {
    const now=vi.spyOn(Date,'now').mockReturnValue(100000);
    for(let i=0;i<25;i++)storage.saveCreateForUndo({id:String(i),title:'Test'});
    expect(state.undoStack).toHaveLength(20);now.mockReturnValue(110001);expect(storage.canUndo()).toBe(false);now.mockRestore();
  });
});
describe('native Chrome sibling index semantics', () => {
  const setupNativeMove = () => {
    nodes.set('12',{id:'12',title:'C',url:'https://c.test',parentId:'2',index:2});
    nodes.set('13',{id:'13',title:'D',url:'https://d.test',parentId:'2',index:3});
    nodes.set('14',{id:'14',title:'E',url:'https://e.test',parentId:'2',index:4});
    const previous = move.getMockImplementation()!;
    move.mockImplementation(async (id,destination) => {
      if(failMove.has(id))throw new Error('denied');
      const node=nodes.get(id)!;const oldParent=node.parentId;const target=destination.parentId || oldParent!;
      const oldChildren=await getChildren(oldParent!);const targetChildren=target===oldParent ? oldChildren : await getChildren(target);
      const oldIndex=oldChildren.findIndex(n=>n.id===id);
      let index=destination.index ?? targetChildren.length;
      if(target===oldParent && oldIndex<index)index--;
      const remaining=targetChildren.filter(n=>n.id!==id);remaining.splice(index,0,node);
      if(target!==oldParent)oldChildren.filter(n=>n.id!==id).forEach((n,i)=>{nodes.get(n.id)!.index=i;});
      remaining.forEach((n,i)=>{nodes.get(n.id)!.parentId=target;nodes.get(n.id)!.index=i;});
      bookmarkEvents.onMoved.emit();return {...node};
    });
    return ()=>move.mockImplementation(previous);
  };
  const order = async () => (await getChildren('2')).map(n=>n.id);
  it('inverts adjacent keyboard moves upward and downward exactly', async () => {
    const restore=setupNativeMove();const original=await order();
    await storage.saveMoveForUndo(original);await storage.moveBookmark('11',{parentId:'2',index:0});await storage.moveBookmark('12',{parentId:'2',index:1});
    expect(await order()).toEqual(['11','12','10','13','14']);expect((await storage.performUndo()).success).toBe(true);expect(await order()).toEqual(original);
    await storage.saveMoveForUndo(original);await storage.moveBookmark('13',{parentId:'2',index:1});expect(await order()).toEqual(['10','13','11','12','14']);
    await storage.performUndo();expect(await order()).toEqual(original);restore();
  });
  it('inverts a batch with both forward and backward moves from their immediate locations', async () => {
    const restore=setupNativeMove();const original=await order();await storage.saveMoveForUndo(['11','12']);
    await storage.moveBookmark('11',{parentId:'2',index:3});await storage.moveBookmark('12',{parentId:'2',index:0});
    expect(await order()).toEqual(['12','10','11','13','14']);await storage.performUndo();expect(await order()).toEqual(original);restore();
  });
  it('inverts only completed writes after a partial forward failure', async () => {
    const restore=setupNativeMove();const original=await order();await storage.saveMoveForUndo(['11','12','13']);
    await storage.moveBookmark('11',{parentId:'2',index:0});await storage.moveBookmark('12',{parentId:'2',index:1});failMove.add('13');
    expect(await storage.moveBookmark('13',{parentId:'2',index:2})).toBeNull();
    await storage.performUndo();expect(await order()).toEqual(original);restore();
  });
  it('retains grouped children in their folder when an earlier restore fails', async () => {
    const restore=setupNativeMove();const original=await order();nodes.set('20',{id:'20',title:'Selected',parentId:'2',index:5});
    await move('11',{parentId:'20',index:0});await move('12',{parentId:'20',index:1});
    await storage.saveCreateFolderFromSelectedForUndo('20',[{id:'11',originalParentId:'2',originalIndex:1},{id:'12',originalParentId:'2',originalIndex:2}]);
    failMove.add('11');expect((await storage.performUndo()).partial).toBe(true);expect(nodes.get('12')?.parentId).toBe('20');
    failMove.clear();await storage.performUndo();expect(await order()).toEqual(original);expect(nodes.has('20')).toBe(false);restore();
  });
  it('resumes a partial undo in reverse write order without shifting restored siblings', async () => {
    const restore=setupNativeMove();const original=await order();await storage.saveMoveForUndo(['11','12']);
    await storage.moveBookmark('11',{parentId:'2',index:0});await storage.moveBookmark('12',{parentId:'2',index:1});failMove.add('11');
    const partial=await storage.performUndo();expect(partial.partial).toBe(true);expect(await order()).toEqual(['11','10','12','13','14']);
    failMove.clear();await storage.performUndo();expect(await order()).toEqual(original);restore();
  });
});
describe('shared bookmark snapshot', () => {
  it('shares concurrent tree reads, counts descendants and invalidates after browser changes', async () => {
    nodes.set('20',{id:'20',title:'Folder',parentId:'2',index:2});nodes.set('21',{id:'21',title:'Nested',url:'https://nested.test',parentId:'20',index:0});
    const [links,folders,entries]=await Promise.all([storage.getTotalBookmarkCount(),storage.getFolderDescendantCount('2'),storage.loadBookmarkSearchEntries()]);
    expect(links).toBe(3);expect(folders).toBe(1);expect(entries).toHaveLength(4);expect(getTree).toHaveBeenCalledTimes(1);
    nodes.get('10')!.title='External edit';bookmarkEvents.onChanged.emit();expect(storage.getCachedBookmarkSearchEntries()).toBeNull();
    const next=await storage.loadBookmarkSearchEntries();expect(next.find(n=>n.item.id==='10')?.title).toBe('external edit');expect(getTree).toHaveBeenCalledTimes(2);
  });
  it('ignores a tree read made stale while it was pending', async () => {
    let release!: (roots: Bookmark[])=>void;
    const old=[{id:'0',title:'',children:[{id:'2',title:'Root',children:[{id:'10',title:'Stale',url:'https://a.test'}]}]}];
    getTree.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    const pending=storage.loadBookmarkSearchEntries();nodes.get('10')!.title='Fresh';bookmarkEvents.onChanged.emit();release(old);
    expect((await pending).find(n=>n.item.id==='10')?.title).toBe('fresh');expect(getTree).toHaveBeenCalledTimes(2);
  });
  it('fails closed when move ancestry cannot be read', async () => {
    await expect(storage.isFolderOrDescendant('missing','2')).rejects.toThrow('Cannot validate');
  });
});
