// New tab with a warm favicon cache (COUNT bookmarks over DOMAINS sites, image responses):
// time until rows are visible and until no placeholder icon remains. Older build
// (BB_BASELINE) against the current one, alternating, 8 samples each.
import {launch,extensionId} from './helium.mjs';
if(!process.env.BB_BASELINE)throw Error('Set BB_BASELINE to the older build folder');
const builds=[process.env.BB_BASELINE,'.output/chrome-mv3'];
const count=Number(process.env.COUNT||1000), domains=Number(process.env.DOMAINS||300);
const run=await launch(`output/helium-fav-${Date.now()}`,builds);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHUlEQVR42mNk+M9Qz0AEYBxVSF+FAP0MAAD//wMAzv0D/ZcX6rsAAAAASUVORK5CYII=','base64');
await run.context.route('https://a.favicon.im/**',r=>r.fulfill({status:200,contentType:'image/png',body:png}));
const w=run.context.serviceWorkers().find(w=>new URL(w.url()).hostname===extensionId(builds[0]));
await w.evaluate(async ({count,domains})=>{for(const n of await chrome.bookmarks.getChildren('2'))await chrome.bookmarks.removeTree(n.id);for(let i=0;i<count;i++)await chrome.bookmarks.create({parentId:'2',title:`Site ${i}`,url:`https://site${i%domains}.test/page/${i}`});},{count,domains});
const init=()=>{window.__t={};const check=()=>{const rows=document.querySelectorAll('#items-grid .list-item[data-item-id]').length;if(rows&&!window.__t.rows)window.__t.rows=performance.now();if(rows&&!document.querySelector('#items-grid [data-favicon-placeholder]')&&!window.__t.icons)window.__t.icons=performance.now();if(!window.__t.icons)requestAnimationFrame(check);};requestAnimationFrame(check);};
for(const b of builds){const p=await run.context.newPage();await p.goto(`chrome-extension://${extensionId(b)}/newtab.html`);await p.waitForSelector('.list-item');await p.waitForTimeout(4000);await p.close();}
const res=Object.fromEntries(builds.map(b=>[b,{rows:[],icons:[]}]));
for(let i=0;i<8;i++)for(const b of (i%2?[...builds].reverse():builds)){const p=await run.context.newPage();await p.addInitScript(init);await p.goto(`chrome-extension://${extensionId(b)}/newtab.html`);await p.waitForFunction(()=>window.__t.icons,null,{timeout:30000});const t=await p.evaluate(()=>window.__t);res[b].rows.push(t.rows);res[b].icons.push(t.icons);await p.close();}
const med=a=>a.toSorted((x,y)=>x-y)[a.length>>1].toFixed(0);
for(const b of builds)console.log(b.padEnd(22),'rows visible',med(res[b].rows),'all favicons shown',med(res[b].icons));
await run.context.close();
