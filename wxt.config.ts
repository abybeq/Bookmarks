import { defineConfig } from 'wxt';
export default defineConfig({
  srcDir: 'src', modules: ['@wxt-dev/module-svelte'],
  filterEntrypoints: process.env.WXT_COMPARE === '1' ? undefined : ['newtab', 'background'],
  manifest: {
    name: 'better bookmarks v3 (local)', version: '3.0.0',
    description: 'A new tab page for your bookmarks. Organize folders, search bookmarks and browsing history, and navigate with your keyboard.',
    permissions: ['storage','tabGroups','history','contextMenus','bookmarks','search','alarms','identity'],
    // Raindrop sync needs no host permission: api.raindrop.io and the sign-in
    // server both allow requests from extension pages (CORS).
    host_permissions: ['https://a.favicon.im/*'],
    action: {default_title: 'better bookmarks', default_icon: {'16':'icons/icon16.png','48':'icons/icon48.png','128':'icons/icon128.png'}},
    icons: {'16':'icons/icon16.png','48':'icons/icon48.png','128':'icons/icon128.png'}
  },
});
