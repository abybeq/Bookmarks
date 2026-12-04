// Pixel comparison of two builds: the same 13 scenes (themes, hover, focus, selection,
// search, menus, scrolled list) in both, compared pixel by pixel in a canvas.
// Usage: BB_BASELINE=<older build folder> npm run compare:visual. Optional CSS=... is
// injected into the current build only, to try a style change before writing it.
// Synthetic bookmarks in an isolated output/ profile.
import {launch,extensionId} from './helium.mjs';
import {writeFile,mkdir} from 'node:fs/promises';
if(!process.env.BB_BASELINE)throw Error('Set BB_BASELINE to the older build folder');
const A=process.env.BB_BASELINE, B='.output/chrome-mv3', css=process.env.CSS||'';
const run=await launch(`output/helium-visual-ab-${Date.now()}`,[A,B]);
const ids={A:extensionId(A),B:extensionId(B)};
await run.context.route('https://a.favicon.im/**',r=>r.fulfill({status:404,body:''}));
const setup=await run.context.newPage();await setup.goto(`chrome-extension://${ids.B}/newtab.html`);
const f=await setup.evaluate(async()=>{for(const n of await chrome.bookmarks.getChildren('2'))await chrome.bookmarks.removeTree(n.id);const folders=[];for(const title of ['Design','Reading','Projects'])folders.push(await chrome.bookmarks.create({parentId:'2',title}));for(let i=0;i<5;i++)await chrome.bookmarks.create({parentId:'2',title:['Figma','Svelte documentation','Notes & references','Internal settings','A long title <safe>'][i],url:i===3?'chrome://settings/':`https://example.test/${i}`});for(let i=0;i<60;i++)await chrome.bookmarks.create({parentId:'2',title:`Filler bookmark ${i}`,url:`https://filler${i%7}.test/${i}`});return folders.map(n=>n.id);});
await setup.close();
await mkdir('output/visual-ab',{recursive:true});
const scenes=[['light','default','home'],['dark','default','home'],['light','blue','home'],['dark','mint','home'],['light','lavender','menu'],['dark','terra','search'],['light','rose','inline'],['dark','frost','more'],['dark','mint','hover'],['light','rose','focus'],['light','blue','select'],['dark','mint','scrolled'],['light','rose','search-many']];
const results=[];
const cmp=await run.context.newPage();
for(const [mode,theme,state] of scenes){
 const shots={};
 for(const v of ['A','B']){
  const page=await run.context.newPage();await page.emulateMedia({colorScheme:mode,reducedMotion:'reduce'});
  if(v==='B'&&css)await page.addInitScript(css=>{document.addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent=css;document.head.append(s);});},css);
  await page.goto(`chrome-extension://${ids[v]}/newtab.html`);
  await page.evaluate(async ({theme,f})=>chrome.storage.local.set({theme,folderIcons:{[f[0]]:'rocket',[f[1]]:'book-open',[f[2]]:'folder-closed'}}),{theme,f});
  await page.reload();await page.waitForSelector('.list-item');await page.waitForTimeout(300);
  if(state==='menu'){await page.locator(`[data-item-id="${f[0]}"]`).click({button:'right'});await page.waitForSelector('#context-menu.active');}
  if(state==='search'){await page.keyboard.type('Figma');await page.waitForSelector('body.search-active');}
  if(state==='search-many'){await page.keyboard.type('fi');await page.waitForSelector('body.search-active');}
  if(state==='inline'){await page.locator(`[data-item-id="${f[0]}"]`).click({button:'right'});await page.locator('#context-edit').click();await page.waitForSelector('.inline-folder-input');}
  if(state==='more'){await page.locator('#more-toggle').click();}
  if(state==='hover'){await page.locator('.list-item').nth(4).hover();}
  if(state==='focus'){await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');}
  if(state==='select'){await page.locator('.list-item').nth(3).click({modifiers:['Meta']});await page.locator('.list-item').nth(4).click({modifiers:['Meta']});await page.mouse.move(5,5);}
  if(state==='scrolled'){await page.mouse.move(640,400);await page.mouse.wheel(0,1200);}
  await page.waitForTimeout(400);
  shots[v]=(await page.screenshot({animations:'disabled',caret:'hide'})).toString('base64');
  await writeFile(`output/visual-ab/${mode}-${theme}-${state}-${v}.png`,Buffer.from(shots[v],'base64'));
  await page.close();
 }
 const changed=await cmp.evaluate(async ({a,b})=>{const load=s=>new Promise(r=>{const i=new Image();i.onload=()=>r(i);i.src='data:image/png;base64,'+s;});const [x,y]=await Promise.all([load(a),load(b)]);const c=document.createElement('canvas');c.width=x.width;c.height=x.height;const g=c.getContext('2d');g.drawImage(x,0,0);const d1=g.getImageData(0,0,c.width,c.height).data;g.clearRect(0,0,c.width,c.height);g.drawImage(y,0,0);const d2=g.getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<d1.length;i+=4){if(Math.max(Math.abs(d1[i]-d2[i]),Math.abs(d1[i+1]-d2[i+1]),Math.abs(d1[i+2]-d2[i+2]))>8)n++;}return {n,size:[x.width,x.height,y.width,y.height]};},{a:shots.A,b:shots.B});
 results.push({scene:`${mode}-${theme}-${state}`,...changed});console.log(`${mode}-${theme}-${state}`,changed.n);
}
await writeFile('output/visual-ab.json',JSON.stringify(results,null,1));
await run.context.close();
if(results.some(r=>r.n))process.exitCode=1;
