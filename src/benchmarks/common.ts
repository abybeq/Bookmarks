export type Node = chrome.bookmarks.BookmarkTreeNode;
export interface Bench { navigate(id:string):Promise<void>; update(id:string,title:string):Promise<void>; }
declare global { interface Window { bench:Bench; benchReady:number; } }
export const frames = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
export async function tree() { return chrome.bookmarks.getTree(); }
export function index(roots:Node[]) { const map = new Map<string,Node>(); const visit = (n:Node) => {map.set(n.id,n); n.children?.forEach(visit);}; roots.forEach(visit); return map; }
