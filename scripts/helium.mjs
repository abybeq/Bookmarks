import { chromium } from 'playwright';
import { resolve, sep } from 'node:path';
import { mkdir,writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
export const extensionId = path => createHash('sha256').update(resolve(path)).digest('hex').slice(0,32).replace(/[0-9a-f]/g,c=>String.fromCharCode(97+parseInt(c,16)));
export async function launch(profile='output/helium-profile',extensions=['.output/chrome-mv3','reference/legacy'],executablePath='/Applications/Helium.app/Contents/MacOS/Helium') {
 const absolute=resolve(profile);
 // Test profiles must stay inside this project's output/ folder, never in a personal browser profile.
 if(!absolute.startsWith(resolve('output')+sep)) throw Error('Test profile must be inside output/');
 await mkdir(absolute,{recursive:true});
 const context=await chromium.launchPersistentContext(absolute,{executablePath,headless:false,viewport:{width:1280,height:900},args:['--no-first-run','--no-default-browser-check',`--disable-extensions-except=${extensions.map(p=>resolve(p)).join(',')}`,`--load-extension=${extensions.map(p=>resolve(p)).join(',')}`]});
 let workers=context.serviceWorkers();
 if(workers.length<extensions.length) {await context.waitForEvent('serviceworker',{timeout:15000}).catch(()=>{});workers=context.serviceWorkers();}
 const ids={};
 for(const w of workers) {const id=new URL(w.url()).hostname;const name=await w.evaluate(()=>chrome.runtime.getManifest().name);ids[name]=id;}
 ids['better bookmarks v3 (local)'] ??= extensionId('.output/chrome-mv3');
 ids['better bookmarks'] ??= extensionId('reference/legacy');
 return {context,ids,version:context.browser()?.version(),profile:absolute};
}
export async function seed(page,count=1000,shape='flat') {
 return page.evaluate(async ({count,shape})=>{
  for(const n of await chrome.bookmarks.getChildren('2')) await chrome.bookmarks.removeTree(n.id);
  const folders=[];
  for(let i=0;i<3;i++) folders.push(await chrome.bookmarks.create({parentId:'2',title:`Folder ${i}`}));
  let nested=folders[0];if(shape==='nested') for(let i=0;i<8;i++)nested=await chrome.bookmarks.create({parentId:nested.id,title:`Nested ${i}`});
  for(let i=0;i<count;i++) await chrome.bookmarks.create({parentId:shape==='nested'?nested.id:(shape==='large-flat' || i<Math.min(count,50)?'2':folders[i%3].id),title:`Bookmark ${String(i).padStart(5,'0')}`,url:`https://example.test/${i}`});
  return {folders:folders.map(f=>f.id),row:(await chrome.bookmarks.getChildren('2')).find(n=>n.url)?.id};
 },{count,shape});
}
export async function save(path,data){await mkdir(resolve(path,'..'),{recursive:true});await writeFile(path,JSON.stringify(data,null,2));}
export function summary(values){const s=values.toSorted((a,b)=>a-b);return {n:s.length,median:s[Math.floor(s.length/2)],p95:s[Math.min(s.length-1,Math.ceil(s.length*.95)-1)],min:s[0],max:s.at(-1)};}
