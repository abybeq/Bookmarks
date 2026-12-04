// Scroll smoothness: frame intervals while wheel-scrolling a long root list, older build
// (BB_BASELINE) against the current one. DATASET=count:shape, WHEELS=number of wheel steps.
import {launch,seed,extensionId} from './helium.mjs';
if(!process.env.BB_BASELINE)throw Error('Set BB_BASELINE to the older build folder');
const builds=[process.env.BB_BASELINE,'.output/chrome-mv3'];
const [count,shape]=(process.env.DATASET||'10000:large-flat').split(':');
const run=await launch(`output/helium-scroll-${Date.now()}`,builds);
await run.context.route('https://a.favicon.im/**',r=>r.fulfill({status:404,body:''}));
const w=run.context.serviceWorkers().find(w=>new URL(w.url()).hostname===extensionId(builds[0]));
await seed(w,Number(count),shape);
for(let rep=0;rep<3;rep++)for(const b of builds){
 const page=await run.context.newPage();
 await page.goto(`chrome-extension://${extensionId(b)}/newtab.html`);await page.waitForSelector('.list-item');await page.waitForTimeout(1000);
 await page.mouse.move(640,450);
 await page.evaluate(()=>{window.__f=[];let last=performance.now();const tick=t=>{window.__f.push(t-last);last=t;if(!window.__stop)requestAnimationFrame(tick);};requestAnimationFrame(tick);});
 for(let i=0;i<Number(process.env.WHEELS||60);i++){await page.mouse.wheel(0,400);await page.waitForTimeout(16);}
 await page.waitForTimeout(300);
 const f=await page.evaluate(()=>{window.__stop=1;return window.__f.slice(1);});
 const s=f.toSorted((a,b)=>a-b);const long=f.filter(x=>x>25).length;
 console.log(b.padEnd(22),'frames',f.length,'median',s[s.length>>1].toFixed(1),'p95',s[Math.floor(s.length*.95)].toFixed(1),'max',s.at(-1).toFixed(0),'frames>25ms',long,'scrollY',await page.evaluate(()=>scrollY));
 await page.close();
}
await run.context.close();
