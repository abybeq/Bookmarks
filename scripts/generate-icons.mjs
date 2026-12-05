import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url));
const source=await readFile(root+'/reference/legacy/modules/font-awesome.js','utf8');
const {ICONS,FOLDER_ICON_NAMES,SEARCH_TERMS}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
await mkdir(root+'/public/folder-icons',{recursive:true});
for(const [name,icon] of Object.entries(ICONS)) await writeFile(root+'/public/folder-icons/'+name+'.svg',`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${icon.viewBox}">${icon.paths.map(p=>`<path d="${p.d}"/>`).join('')}</svg>`);
const names=new Set(['folder-closed','globe','link','magnifying-glass','clock-rotate-left','chevron-down','bookmark','gear','puzzle-piece','download','key','flag','table-cells-large','circle-info','window-maximize','shield','print','eye','universal-access','microchip','network-wired','arrows-rotate','credit-card']);
await writeFile(root+'/src/modules/startup-icons.ts',`// Generated from the pinned Font Awesome Free 6.7.2 source. See THIRD_PARTY_NOTICES.md.\nexport interface IconDefinition {viewBox: string; paths: {d: string}[]}\nexport const ICONS: Record<string, IconDefinition> = ${JSON.stringify(Object.fromEntries([...names].map(n=>[n,ICONS[n]])))};\n// Names are small; full SVG paths and search terms are loaded only in the picker.\nexport const FOLDER_ICON_NAMES: string[] = ${JSON.stringify(FOLDER_ICON_NAMES)};\n`);
// The picker draws every icon from this one file (geometry included), so opening it never waits on 1,400 separate SVG loads.
const pickerIcons=Object.fromEntries(FOLDER_ICON_NAMES.map(n=>[n,[ICONS[n].viewBox,...ICONS[n].paths.map(p=>p.d)]]));
await writeFile(root+'/public/folder-icon-catalog.json',JSON.stringify({names:FOLDER_ICON_NAMES,searchTerms:SEARCH_TERMS,icons:pickerIcons}));
