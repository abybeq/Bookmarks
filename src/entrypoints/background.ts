import { defineBackground } from 'wxt/utils/define-background';
import { initRaindropSync } from '../sync/service';
export default defineBackground(() => {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.create({id:'open-bookmarks',title:'Open better bookmarks',contexts:['page']});
  });
  const open = () => { void chrome.tabs.create({url:chrome.runtime.getURL('newtab.html')}); };
  chrome.contextMenus.onClicked.addListener(info => { if(info.menuItemId === 'open-bookmarks') open(); });
  chrome.action.onClicked.addListener(open);
  // Raindrop sync: alarms, bookmark events and messages from the new tab page.
  initRaindropSync();
});
