import {launch,save} from './helium.mjs';
import {mkdir} from 'node:fs/promises';
const run=await launch('output/helium-visual-profile');await mkdir('output/visual',{recursive:true});
const variants=[['legacy',run.ids['better bookmarks']],['v3',run.ids['better bookmarks v3 (local)']]];const results={browser:run.version,screenshots:[],errors:[]};
try{
 await run.context.route('https://a.favicon.im/**',r=>r.fulfill({status:404,body:''}));
 const setup=await run.context.newPage();await setup.goto(`chrome-extension://${variants[1][1]}/newtab.html`);
 const f=await setup.evaluate(async()=>{for(const n of await chrome.bookmarks.getChildren('2'))await chrome.bookmarks.removeTree(n.id);const folders=[];for(const title of ['Design','Reading','Projects'])folders.push(await chrome.bookmarks.create({parentId:'2',title}));for(let i=0;i<5;i++)await chrome.bookmarks.create({parentId:'2',title:['Figma','Svelte documentation','Notes & references','Internal settings','A long title <safe>'][i],url:i===3?'chrome://settings/':`https://example.test/${i}`});return folders.map(n=>n.id);});
 await setup.close();
 for(const [mode,theme,state] of [['light','default','home'],['dark','default','home'],['light','blue','home'],['dark','mint','home'],['light','lavender','menu'],['dark','terra','search'],['light','rose','inline'],['dark','frost','more']]){
  for(const [variant,id] of variants){
   const page=await run.context.newPage();page.on('pageerror',e=>results.errors.push({variant,message:e.message}));await page.emulateMedia({colorScheme:mode,reducedMotion:'reduce'});await page.goto(`chrome-extension://${id}/newtab.html`);await page.evaluate(async ({theme,f})=>chrome.storage.local.set({theme,folderIcons:{[f[0]]:'rocket',[f[1]]:'book-open',[f[2]]:'folder-closed'}}),{theme,f});await page.reload();await page.waitForSelector('.list-item');await page.waitForTimeout(250);
   if(state==='menu'){await page.locator(`[data-item-id="${f[0]}"]`).click({button:'right'});await page.waitForSelector('#context-menu.active');}
   if(state==='search'){await page.keyboard.type('Figma');await page.waitForSelector('body.search-active');await page.waitForTimeout(300);}
   if(state==='inline'){await page.locator(`[data-item-id="${f[0]}"]`).click({button:'right'});await page.locator('#context-edit').click();await page.waitForSelector('.inline-folder-input');}
   if(state==='more'){await page.locator('#more-toggle').click();}
   const path=`output/visual/${mode}-${theme}-${state}-${variant}.png`;await page.screenshot({path,animations:'disabled',caret:'hide'});
   results.screenshots.push({variant,mode,theme,state,path,geometry:await page.evaluate(()=>Array.from(document.querySelectorAll('.list-item')).map(el=>({title:el.querySelector('.list-item-title')?.textContent,rect:JSON.stringify(el.getBoundingClientRect()),type:el.getAttribute('data-type')})))});await page.close();
  }
 }
 await save('output/visual-parity.json',results);
}finally{await run.context.close();}
