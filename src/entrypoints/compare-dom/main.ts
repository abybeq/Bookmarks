import { tree,index,frames,type Node } from '../../benchmarks/common';
const nodes = index(await tree());
const grid = document.getElementById('items-grid')!;
const rows = new Map<string,HTMLElement>();
function row(n:Node) {
 const el = document.createElement(n.url?'a':'div'); el.className='list-item';el.dataset.itemId=n.id;
 if(n.url) (el as HTMLAnchorElement).href = n.url;
 const icon=document.createElement('div');icon.className='list-item-icon';icon.textContent=n.url?'↗':'▣';
 const title=document.createElement('span');title.className='list-item-title';title.textContent=n.title;
 const meta=document.createElement('span');meta.className=n.url?'list-item-url':'list-item-meta';meta.textContent=n.url?new URL(n.url).hostname:String(n.children?.length ?? 0);
 el.append(icon,title,meta);rows.set(n.id,el);
 if(!n.url) el.onclick=()=>{void navigate(n.id);};return el;
}
async function navigate(id:string) {
 rows.clear();const fragments=(['folder','link'] as const).map(type=>{const section=document.createElement('div');section.className='list-section';for(const n of nodes.get(id)?.children??[]) if(Boolean(n.url)===(type==='link')) section.append(row(n));return section;});
 grid.replaceChildren(...fragments);await frames();
}
window.bench={navigate,async update(id,title){const n=await chrome.bookmarks.update(id,{title});nodes.set(id,{...nodes.get(id)!,...n}); const el=rows.get(id)?.querySelector('.list-item-title');if(el)el.textContent=title;await frames();}};
await navigate('2');window.benchReady=performance.now();
