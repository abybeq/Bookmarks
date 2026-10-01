import {launch,seed,save,summary} from './helium.mjs';
const run=await launch();console.log({ids:run.ids,version:run.version});
try {
 const id=run.ids['better bookmarks v3 (local)'];if(!id)throw Error('V3 not loaded');
 const setup=await run.context.newPage();await setup.goto(`chrome-extension://${id}/compare-dom.html`);
 const dataset=await seed(setup,1000);await setup.close();
 const result={browser:run.version,profile:run.profile,dataset:{count:1000,...dataset},samples:{}};
 for(const kind of ['dom','svelte'])result.samples[kind]={startup:[],navigate:[],update:[]};
 for(let i=0;i<20;i++) for(const kind of i%2?['svelte','dom']:['dom','svelte']) {
  const page=await run.context.newPage();await page.goto(`chrome-extension://${id}/compare-${kind}.html`);await page.waitForFunction(()=>window.benchReady>0);
  const s=await page.evaluate(async ({folder,row,i})=>{const startup=window.benchReady;let t=performance.now();await window.bench.navigate(folder);const navigate=performance.now()-t;await window.bench.navigate('2');t=performance.now();await window.bench.update(row,`Updated ${i}`);return {startup,navigate,update:performance.now()-t};},{folder:dataset.folders[0],row:dataset.row,i});
  for(const key of Object.keys(s))result.samples[kind][key].push(s[key]);await page.close();
 }
 result.summary=Object.fromEntries(Object.entries(result.samples).map(([kind,s])=>[kind,Object.fromEntries(Object.entries(s).map(([key,v])=>[key,summary(v)]))]));
 await save('output/compare.json',result);console.log(JSON.stringify(result.summary,null,2));
} finally{await run.context.close();}
