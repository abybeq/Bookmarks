import { beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
let data: Record<string, unknown>;
let changeListener: (changes: Record<string,chrome.storage.StorageChange>, area: string) => void;
let rejectWrite = false;
let bodyTheme: string | null;
const get = vi.fn(async (key:string) => ({[key]:data[key]}));
const set = vi.fn(async (value:Record<string,unknown>) => { if(rejectWrite)throw new Error('quota'); Object.assign(data,value); });
let storage: typeof import('../src/modules/storage');
beforeEach(async () => {
  vi.resetModules();vi.clearAllMocks(); data={};rejectWrite=false;bodyTheme=null;
  const event = {addListener:vi.fn()};
  vi.stubGlobal('chrome',{bookmarks:{onCreated:event,onRemoved:event,onChanged:event,onMoved:event,onChildrenReordered:event,onImportEnded:event},storage:{local:{get,set},onChanged:{addListener:(fn:typeof changeListener)=>{changeListener=fn;}}},runtime:{getURL:(s:string)=>s}});
  vi.stubGlobal('navigator',{});
  vi.stubGlobal('document',{body:{setAttribute:(_name:string,value:string)=>{bodyTheme=value;},removeAttribute:()=>{bodyTheme=null;}},dispatchEvent:vi.fn()});
  vi.stubGlobal('CustomEvent',class {constructor(public type:string){}});
  storage=await import('../src/modules/storage');
});
it('idempotently validates v2 settings without rewriting the source',async () => {
  data={theme:{bad:true},folderIcons:{'10':'cat','11':'not-an-icon','12':55,'__proto__':'cat','13':'folder-closed'}};
  await storage.loadTheme();await storage.loadFolderIcons();expect(bodyTheme).toBe('frost');expect(storage.getFolderIconName('10')).toBe('cat');expect(storage.getFolderIconName('11')).toBe('folder-closed');
  await storage.loadTheme();await storage.loadFolderIcons();expect(set).not.toHaveBeenCalled();expect(data.theme).toEqual({bad:true});
});
it('merges simultaneous icon saves and retains an externally added mapping',async () => {
  data.folderIcons={'20':'star'};
  await Promise.all([storage.setFolderIconName('10','cat'),storage.setFolderIconName('11','heart')]);
  expect(data.folderIcons).toEqual({'20':'star','10':'cat','11':'heart'});
  data.folderIcons={...(data.folderIcons as Record<string,string>),'30':'fish'};
  await storage.setFolderIconName('10','folder-closed');expect(data.folderIcons).toEqual({'20':'star','11':'heart','30':'fish'});
});
it('retains the previous local setting when browser storage rejects a write',async () => {
  data.folderIcons={'10':'cat'};await storage.loadFolderIcons();rejectWrite=true;
  expect(await storage.setFolderIconName('10','heart')).toBe(false);expect(storage.getFolderIconName('10')).toBe('cat');expect(data.folderIcons).toEqual({'10':'cat'});
});
it('rolls back a failed theme save to the persisted setting',async () => {
  data.theme='blue';await storage.loadTheme();storage.applyTheme('rose');rejectWrite=true;
  expect(await storage.saveTheme('rose')).toBe(false);expect(bodyTheme).toBe('blue');expect(data.theme).toBe('blue');
});
it('observes settings changes from other tabs and preserves default semantics',async () => {
  changeListener({theme:{newValue:'blue'},folderIcons:{newValue:{'10':'cat'}}},'local');expect(bodyTheme).toBe('blue');expect(storage.getFolderIconName('10')).toBe('cat');expect(document.dispatchEvent).toHaveBeenCalled();
  changeListener({theme:{newValue:'default'},folderIcons:{newValue:null}},'local');expect(bodyTheme).toBeNull();expect(storage.getFolderIconName('10')).toBe('folder-closed');
  changeListener({theme:{newValue:'rose'}},'sync');expect(bodyTheme).toBeNull();
});
it('resolves a saved custom icon before loading the picker catalog',async () => {
  const {getFolderIconSvg,folderIconOptions}=await import('../src/modules/utils');expect(folderIconOptions).toEqual(['folder-closed']);expect(getFolderIconSvg('cat')).toContain("/folder-icons/cat.svg");expect(getFolderIconSvg('cat')).toContain('var(--text-secondary)');expect(getFolderIconSvg('<script>')).not.toContain('<script>');
});
it('loads picker search terms on demand and retries a failed catalog request',async () => {
  const fetch=vi.fn().mockRejectedValueOnce(new Error('temporary')).mockResolvedValue({ok:true,json:async()=>({searchTerms:{cat:['kitten']}})});vi.stubGlobal('fetch',fetch);
  const utils=await import('../src/modules/utils');const search=await import('../src/modules/icon-search');
  await expect(utils.loadFolderIconCatalog()).rejects.toThrow('temporary');await Promise.all([utils.loadFolderIconCatalog(),utils.loadFolderIconCatalog()]);expect(fetch).toHaveBeenCalledTimes(2);expect(utils.folderIconOptions.length).toBeGreaterThan(1000);expect(search.searchFolderIcons('kitten')).toEqual(['cat']);
});
it('draws every picker icon inline from the catalog and skips unsafe geometry',async () => {
  const catalog=JSON.parse(readFileSync('public/folder-icon-catalog.json','utf8'));
  const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>({searchTerms:{},icons:{cat:catalog.icons.cat,dog:['0 0 10 10','M0 0"/><script>'],'not-an-icon':['0 0 10 10','M0 0']}})});vi.stubGlobal('fetch',fetch);
  const utils=await import('../src/modules/utils');await utils.loadFolderIconCatalog();
  expect(utils.getFolderIconSvg('cat')).toContain(`<path d="${catalog.icons.cat[1]}"/>`);expect(utils.getFolderIconSvg('cat')).not.toContain('mask:');
  expect(utils.getFolderIconSvg('dog')).toContain('/folder-icons/dog.svg');expect(utils.getFolderIconSvg('dog')).not.toContain('<script>');
  expect(Object.keys(catalog.icons).sort()).toEqual([...catalog.names].sort());
});
it('keeps faviconCache schema version two and seven-day expiration',async () => {
  let requestedName='',requestedVersion=0;
  const records = new Map<string,unknown>([['fresh',{domain:'fresh',dataUrl:'data:image/png;base64,a',timestamp:Date.now()}],['expired',{domain:'expired',dataUrl:'data:image/png;base64,b',timestamp:Date.now()-8*24*60*60*1000}],['broken',{domain:'broken',dataUrl:55,timestamp:'bad'}]]);
  const db={objectStoreNames:{contains:()=>true},transaction:()=>({objectStore:()=>({get:(domain:string)=>{const req:{result:unknown;onsuccess?:()=>void}={result:records.get(domain)};queueMicrotask(()=>req.onsuccess?.());return req;}})}),close:vi.fn()};
  vi.stubGlobal('indexedDB',{open:(name:string,version:number)=>{requestedName=name;requestedVersion=version;const req:{result:unknown;onsuccess?:()=>void}={result:db};queueMicrotask(()=>req.onsuccess?.());return req;}});
  const favicons=await import('../src/services/favicons');await favicons.initFaviconCache();expect(requestedName).toBe('faviconCache');expect(requestedVersion).toBe(2);
  expect(await favicons.getCachedFavicon('fresh')).toBe('data:image/png;base64,a');expect(await favicons.getCachedFavicon('expired')).toBeNull();expect(await favicons.getCachedFavicon('broken')).toBeNull();
});
it('loads all saved favicons into memory with one startup read and keeps the same validity rules',async () => {
  const now=Date.now();
  const records=[{domain:'fresh',dataUrl:'data:image/png;base64,a',timestamp:now},{domain:'expired',dataUrl:'data:image/png;base64,b',timestamp:now-8*24*60*60*1000},{domain:'future',dataUrl:'data:image/png;base64,c',timestamp:now+60000},{domain:'broken',dataUrl:55,timestamp:'bad'}];
  const get=vi.fn((domain:string)=>{const req:{result:unknown;onsuccess?:()=>void}={result:records.find(r=>r.domain===domain)};queueMicrotask(()=>req.onsuccess?.());return req;});
  const getAll=vi.fn(()=>{const req:{result:unknown;onsuccess?:()=>void}={result:records};queueMicrotask(()=>req.onsuccess?.());return req;});
  const db={objectStoreNames:{contains:()=>true},transaction:()=>({objectStore:()=>({get,getAll})}),close:vi.fn()};
  vi.stubGlobal('indexedDB',{open:()=>{const req:{result:unknown;onsuccess?:()=>void}={result:db};queueMicrotask(()=>req.onsuccess?.());return req;}});
  const favicons=await import('../src/services/favicons');await favicons.initFaviconCache();
  expect(getAll).toHaveBeenCalledTimes(1);
  // Fresh entries come from memory without a per-site read.
  expect(await favicons.getCachedFavicon('fresh')).toBe('data:image/png;base64,a');expect(get).not.toHaveBeenCalled();
  for(const domain of ['expired','future','broken'])expect(await favicons.getCachedFavicon(domain)).toBeNull();
});
it('deduplicates parallel favicon fetches and tolerates unavailable IndexedDB',async () => {
  vi.stubGlobal('indexedDB',undefined);vi.stubGlobal('document',{querySelectorAll:()=>[]});vi.stubGlobal('CSS',{escape:(s:string)=>s});
  const fetch=vi.fn(async()=>({status:404}));vi.stubGlobal('fetch',fetch);
  const favicons=await import('../src/services/favicons');expect(await favicons.initFaviconCache()).toBeNull();
  expect(await Promise.all([favicons.fetchAndCacheFavicon('https://a.test/one'),favicons.fetchAndCacheFavicon('https://a.test/two')])).toEqual(['icons/bookmark.svg','icons/bookmark.svg']);expect(fetch).toHaveBeenCalledTimes(1);
});

function bundledSvgParser() {
  return class {
    parseFromString(source: string) {
      const svg = source.match(/<svg[^>]*viewBox="([^"]*)"[^>]*>/);
      return {
        documentElement: { localName: svg ? 'svg' : 'parsererror', getAttribute: () => svg?.[1] || '' },
        querySelector: (selector: string) => selector === 'parsererror' && !svg ? {} : null,
        querySelectorAll: () => [...source.matchAll(/<path[^>]*d="([^"]*)"/g)].map(match => ({ getAttribute: () => match[1] }))
      };
    }
  };
}
it('prepares delayed visible custom SVGs before applying them and deduplicates local reads', async () => {
  vi.stubGlobal('DOMParser', bundledSvgParser());
  let release!: (response: {ok: boolean; text: () => Promise<string>}) => void;
  const fetch=vi.fn(() => new Promise(resolve => { release=resolve; }));vi.stubGlobal('fetch', fetch);
  const utils=await import('../src/modules/utils');let applied='';
  expect(utils.needsFolderIconPreparation(['cat'])).toBe(true);
  const first=utils.prepareFolderIcons(['cat','cat','folder-closed','invalid']).then(() => {applied=utils.getFolderIconSvg('cat');});
  const duplicate=utils.prepareFolderIcons(['cat']);
  expect(fetch).toHaveBeenCalledTimes(1);expect(fetch).toHaveBeenCalledWith('/folder-icons/cat.svg');expect(applied).toBe('');
  release({ok:true,text:async()=>'<svg viewBox="0 0 24 24"><path d="M0 0L24 24Z"/></svg>'});await Promise.all([first,duplicate]);
  expect(applied).toContain('<path d="M0 0L24 24Z"/>');expect(applied).not.toContain('mask:');expect(utils.needsFolderIconPreparation(['cat'])).toBe(false);
  await utils.prepareFolderIcons(['cat','folder-closed']);expect(fetch).toHaveBeenCalledTimes(1);expect(utils.folderIconOptions).toEqual(['folder-closed']);
});
it('shows an inline default after failed bundled SVG preparation and allows a safe retry', async () => {
  vi.stubGlobal('DOMParser', bundledSvgParser());const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
  const fetch=vi.fn().mockRejectedValueOnce(new Error('local read failed')).mockResolvedValue({ok:true,text:async()=>'<svg viewBox="0 0 24 24"><path d="M0 0L24 24Z"/><script>unexpected()</script></svg>'});vi.stubGlobal('fetch',fetch);
  const utils=await import('../src/modules/utils');await utils.prepareFolderIcons(['cat']);
  expect(utils.getFolderIconSvg('cat')).toBe(utils.getFolderIconSvg('folder-closed'));expect(utils.needsFolderIconPreparation(['cat'])).toBe(false);
  await utils.prepareFolderIcons(['cat']);const svg=utils.getFolderIconSvg('cat');expect(svg).toContain('M0 0L24 24Z');expect(svg).not.toContain('script');expect(fetch).toHaveBeenCalledTimes(2);warning.mockRestore();
});
it('rejects malformed bundled geometry without inserting fetched markup', async () => {
  vi.stubGlobal('DOMParser', bundledSvgParser());const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
  const fetch=vi.fn().mockResolvedValue({ok:true,text:async()=>'<svg viewBox="0 0 0 24"><path d="M0 0"/></svg>'});vi.stubGlobal('fetch',fetch);
  const utils=await import('../src/modules/utils');await utils.prepareFolderIcons(['cat']);expect(utils.getFolderIconSvg('cat')).toBe(utils.getFolderIconSvg('folder-closed'));warning.mockRestore();
});

it.each(['offline','500','reader'])('keeps a themed domain placeholder after %s and retries without rerendering the row', async failure => {
  vi.stubGlobal('indexedDB',undefined);vi.stubGlobal('CSS',{escape:(s:string)=>s});
  const placeholder='icons/bookmark.svg#retry.test';
  const row={dataset:{faviconFallback:'globe'},outerHTML:`<span data-favicon-placeholder="${placeholder}"><svg></svg></span>`};
  vi.stubGlobal('document',{querySelectorAll:(selector:string)=>selector.startsWith('[data-favicon-placeholder=') && row.outerHTML.includes(`data-favicon-placeholder="${placeholder}"`) ? [row] : []});
  const validResponse={ok:true,status:200,blob:async()=>new Blob(['image-bytes'],{type:'image/png'})};
  const fetch=vi.fn();
  if(failure==='offline')fetch.mockRejectedValueOnce(new Error('offline'));
  else if(failure==='500')fetch.mockResolvedValueOnce({ok:false,status:500});
  else fetch.mockResolvedValueOnce(validResponse);
  fetch.mockResolvedValue(validResponse);vi.stubGlobal('fetch',fetch);
  let readerFails=failure==='reader';
  vi.stubGlobal('FileReader',class {
    result='data:image/png;base64,recovered';onload?:()=>void;onerror?:()=>void;
    readAsDataURL(){queueMicrotask(()=>{if(readerFails){readerFails=false;this.onerror?.();}else this.onload?.();});}
  });
  const favicons=await import('../src/services/favicons');await favicons.initFaviconCache();
  expect(await favicons.fetchAndCacheFavicon('https://retry.test/one')).toBe('icons/bookmark.svg');
  expect(row.outerHTML).toContain(`data-favicon-placeholder="${placeholder}"`);expect(row.outerHTML).toContain('<svg');expect(row.outerHTML).not.toContain('<img');
  expect(await favicons.getCachedFavicon('retry.test')).toBeNull();
  // No row reconstruction or render-record update: the next same-domain request finds the old marker.
  expect(await favicons.fetchAndCacheFavicon('https://retry.test/two')).toBe('data:image/png;base64,recovered');
  expect(row.outerHTML).toContain('<img src="data:image/png;base64,recovered"');expect(fetch).toHaveBeenCalledTimes(2);
});
