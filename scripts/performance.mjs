import {launch,seed,save,summary} from './helium.mjs';
import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const run=await launch(`output/helium-performance-${Date.now()}`);
const results={browser:run.version,device:{platform:process.platform,arch:process.arch,cpu:execFileSync('sysctl',['-n','machdep.cpu.brand_string'],{encoding:'utf8'}).trim(),memory:execFileSync('sysctl',['-n','hw.memsize'],{encoding:'utf8'}).trim()},method:'Headed Helium production pages, alternating versions. Network icons return 404. Same isolated bookmark data restored before each dataset, then shared unchanged by both variants; synthetic generation outside measurements. Visible measures navigation start to full row count and two rAFs; startup additionally waits for all three document keyboard controllers to register. Both versions have exactly three startup document keydown listeners. Legacy keyboard initialization is idle deferred; timed interactions explicitly wait for it. Runtime interaction includes two rAFs. Browser startup excluded. Repeat uses warm file and icon caches. First sample per dataset is separately identified.',datasets:[]};
const variants=[{name:'legacy',id:run.ids['better bookmarks']},{name:'v3',id:run.ids['better bookmarks v3 (local)']}];
const repetitions = Number(process.env.BB_PERF_REPETITIONS || 12);
results.errors = [];
results.buildJsSha256={};
for(const name of (await readdir('.output/chrome-mv3/chunks')).filter(name=>name.endsWith('.js')))results.buildJsSha256[name]=createHash('sha256').update(await readFile(`.output/chrome-mv3/chunks/${name}`)).digest('hex');
results.referenceArchiveSha256=createHash('sha256').update(await readFile('reference/current-v2.zip')).digest('hex');
results.method += ' Navigation additionally waits for the complete destination row count. Search waits for the exact final query and expected bookmark count. Retained JS heap is sampled after explicit DevTools collection outside timed interactions; raw heap is also retained.';
const datasets = [[50,'flat'],[1000,'flat'],[10000,'flat'],[10000,'large-flat'],[10000,'nested']]
 .filter(([count,shape])=>!process.env.BB_PERF_DATASET || process.env.BB_PERF_DATASET === `${count}:${shape}`);
results.repetitions = repetitions;
try {
 await run.context.route('https://a.favicon.im/**',route=>route.fulfill({status:404,body:''}));
 const setup=run.context.serviceWorkers().find(w=>new URL(w.url()).hostname===variants[1].id);if(!setup)throw Error('V3 background worker unavailable');
 for(const [count,shape] of datasets) {
  console.log(`Measuring ${count} ${shape}`);
  const dataset={count,shape,versions:{}};
  const fixture=await seed(setup,count,shape);
  const expected=await setup.evaluate(async()=> (await chrome.bookmarks.getChildren('2')).length);
  for(const variant of variants) dataset.versions[variant.name]={samples:{startup:[],visible:[],navigation:[],search:[],selectAll:[],heap:[],heapRetained:[]}};
  const destinationCount = await setup.evaluate(async id=>(await chrome.bookmarks.getChildren(id)).length,fixture.folders[0]);
  const expectedMatches = Array.from({length:count},(_,index)=>String(index).padStart(5,'0')).filter(title=>title.includes('000')).length;
  for(let i=0;i<repetitions;i++) for(const variant of i%2?[...variants].reverse():variants) {
    const samples=dataset.versions[variant.name].samples;
    const page=await run.context.newPage();await page.addInitScript(expected=>{
     window.__ready=0;window.__visible=0;window.__keyboardListeners=0;
     const original=Document.prototype.addEventListener;
     Document.prototype.addEventListener=function(type,...args){if(type==='keydown'){window.__keyboardListeners++;observe();}return original.call(this,type,...args);};
     const observe=()=>{
      const complete=document.querySelectorAll('#items-grid .list-item[data-item-id]').length===expected;
      if(complete && !window.__visible){window.__visible=-1;requestAnimationFrame(()=>requestAnimationFrame(()=>{window.__visible=performance.now();}));}
      if(complete && window.__keyboardListeners>=3 && !window.__ready) {
       window.__ready=-1;requestAnimationFrame(()=>requestAnimationFrame(()=>{window.__ready=performance.now();}));
      }
     };new MutationObserver(observe).observe(document,{subtree:true,childList:true});
    },expected);
    console.log('sample',count,shape,variant.name,i);
    page.on('pageerror',error=>{results.errors.push({variant:variant.name,count,shape,message:error.message});console.log('PAGE ERROR',variant.name,error.message);});
    await page.goto(`chrome-extension://${variant.id}/newtab.html`);await page.waitForFunction(()=>window.__ready>0,{},{timeout:30000});
    samples.startup.push(await page.evaluate(()=>window.__ready));
    samples.visible.push(await page.evaluate(()=>window.__visible));
    const cdp=await run.context.newCDPSession(page);const memory=await cdp.send('Runtime.getHeapUsage');samples.heap.push(memory.usedSize);
    await cdp.send('HeapProfiler.collectGarbage');samples.heapRetained.push((await cdp.send('Runtime.getHeapUsage')).usedSize);await cdp.detach();
    const t=await page.evaluate(async ({id,count})=>{const row=document.querySelector(`[data-item-id="${id}"]`);const start=performance.now();row.click();await new Promise(resolve=>{const check=()=>{if(location.hash===`#folder/${id}` && document.querySelector('.breadcrumb-current') && document.querySelectorAll('#items-grid .list-item[data-item-id]').length===count)requestAnimationFrame(()=>requestAnimationFrame(resolve));else requestAnimationFrame(check);};check();});return performance.now()-start;},{id:fixture.folders[0],count:destinationCount});
    samples.navigation.push(t);
    await page.goto(`chrome-extension://${variant.id}/newtab.html`);await page.waitForSelector('.list-item');await page.waitForFunction(()=>window.__keyboardListeners>=3);
    // Real keyboard input; clock begins immediately before search event is dispatched.
    await page.evaluate(()=>{window.__searchStart=performance.now();});await page.keyboard.type('Bookmark 000');
    try { await page.waitForFunction(expected=>document.querySelector('#search-input')?.value==='Bookmark 000' && document.querySelectorAll('.bookmarks-section .list-item[data-type="link"]').length===expected,expectedMatches,{timeout:30000}); } catch(error) {console.log(await page.evaluate(()=>({text:document.body.innerText,input:document.querySelector('#search-input')?.value,active:document.activeElement?.id,keys:window.__keyboardListeners})));throw error;}
    samples.search.push(await page.evaluate(async()=>{await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));return performance.now()-window.__searchStart;}));
    await page.keyboard.press('Escape');await page.waitForSelector('body:not(.search-active)');
    // Legacy retains focus on its hidden input; normalize focus outside timed selection.
    await page.evaluate(()=>document.activeElement?.blur());
    await page.waitForFunction(expected=>document.querySelectorAll('.list-item[data-item-id]').length===expected,expected);
    await page.evaluate(()=>{window.__selectionStart=performance.now();});await page.keyboard.press('Meta+a');
    await page.waitForFunction(expected=>document.querySelectorAll('.list-item.selected').length===expected,expected);
    samples.selectAll.push(await page.evaluate(async()=>{await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));return performance.now()-window.__selectionStart;}));
    await page.close();
  }
  for(const variant of variants) {
   const samples=dataset.versions[variant.name].samples;
   dataset.versions[variant.name]={firstOpening:samples.startup[0],samples,summary:Object.fromEntries(Object.entries(samples).map(([key,v])=>[key,summary(key==='startup'?v.slice(1):v)]))};
   console.log(variant.name,dataset.versions[variant.name].summary);
  }
  results.datasets.push(dataset);await save('output/performance.json',results);
 }

} finally{await run.context.close();}
if(results.errors.length)process.exitCode=1;
