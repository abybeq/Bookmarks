// Interactive companion for CUA native Helium actions. Own disposable profile only.
import {launch,save} from './helium.mjs';
import {createInterface} from 'node:readline';
import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const run=await launch('output/helium-native-desktop-profile',['.output/chrome-mv3'],process.env.BB_NATIVE_HELIUM);
const id=run.ids['better bookmarks v3 (local)'];
const url=`chrome-extension://${id}/newtab.html`;
const reportPath=process.env.BB_NATIVE_REPORT ?? 'docs/evidence/native-desktop.json';
const report={started:new Date().toISOString(),browser:run.version,profile:run.profile,extensionId:id,buildJsSha256:{},cases:[],errors:[]};
for(const name of (await readdir('.output/chrome-mv3/chunks')).filter(n=>n.endsWith('.js')))report.buildJsSha256[name]=createHash('sha256').update(await readFile('.output/chrome-mv3/chunks/'+name)).digest('hex');
await run.context.route('https://native-test.test/**',r=>r.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>V3 isolated native test</title><h1>V3 isolated native test</h1><textarea aria-label="Clipboard witness" style="width:700px;height:200px"></textarea><p>Native context menu target</p>'}));
await run.context.route('https://a.favicon.im/**',r=>r.fulfill({status:404,body:''}));
run.context.on('page',p=>p.on('pageerror',e=>report.errors.push(e.message)));
let page=await run.context.newPage();await page.goto(url);
const fixture=await page.evaluate(async()=>{
 for(const n of await chrome.bookmarks.getChildren('2'))await chrome.bookmarks.removeTree(n.id);
 const folder=await chrome.bookmarks.create({parentId:'2',title:'Native destination'});
 const a=await chrome.bookmarks.create({parentId:'2',title:'Native clipboard Alpha',url:'https://native-alpha.test/path?q=one&two=2'});
 const b=await chrome.bookmarks.create({parentId:'2',title:'Native clipboard Beta',url:'https://native-beta.test/path'});
 return {folder:folder.id,a:a.id,b:b.id};
});await page.reload();await page.bringToFront();
let witness;
console.log(JSON.stringify({ready:true,id,fixture}));
const input=createInterface({input:process.stdin,crlfDelay:Infinity});
for await(const line of input){try{
 const command=JSON.parse(line);
 if(command.action==='status')console.log(JSON.stringify({pages:run.context.pages().map(p=>({url:p.url()})),tree:await page.evaluate(()=>chrome.bookmarks.getTree())}));
 if(command.action==='witness'){witness??=await run.context.newPage();await witness.goto('https://native-test.test/witness');await witness.bringToFront();}
 if(command.action==='witness-read')console.log(JSON.stringify({clipboardWitness:await witness.locator('textarea').inputValue()}));
 if(command.action==='manager'){page=run.context.pages().find(p=>p.url().startsWith(url))??await run.context.newPage();await page.goto(url+(command.folder?'#'+command.folder:''));await page.bringToFront();}
 if(command.action==='record'){report.cases.push(command.case);await save(reportPath,report);}
 if(command.action==='stop-worker'){const cdp=await run.context.newCDPSession(page);await cdp.send('ServiceWorker.enable');await cdp.send('ServiceWorker.stopAllWorkers');await cdp.detach();console.log('Stopped workers through CDP; native action must wake background.');}
 if(command.action==='close'){report.finished=new Date().toISOString();await save(reportPath,report);break;}
 console.log('DONE '+command.action);
 }catch(e){console.log('ERROR '+String(e));}}
input.close();process.stdin.pause();await run.context.close();
