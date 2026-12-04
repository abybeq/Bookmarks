// Visual check of the Raindrop sync UI with a faked "connected" status.
// No network: the background has no token, so it never calls Raindrop.
// Run: BB_HEADLESS=1 node scripts/verify-raindrop-ui.mjs
import { launch } from './helium.mjs';
import { rm } from 'node:fs/promises';
const profile = 'output/raindrop/ui-profile';
await rm(profile, { recursive: true, force: true });
const { context, ids } = await launch(profile, ['.output/chrome-mv3']);
const id = ids['better bookmarks v3 (local)'];
const page = await context.newPage();
await page.goto(`chrome-extension://${id}/newtab.html`);
const seeded = await page.evaluate(async () => {
  for (const n of await chrome.bookmarks.getChildren('2')) await chrome.bookmarks.removeTree(n.id);
  const local = await chrome.bookmarks.create({ parentId: '2', title: 'Design' });
  await chrome.bookmarks.create({ parentId: local.id, title: 'Figma', url: 'https://figma.com/' });
  const unsorted = await chrome.bookmarks.create({ parentId: '2', title: 'Unsorted' });
  const linked = await chrome.bookmarks.create({ parentId: '2', title: 'Design' });
  const longOne = await chrome.bookmarks.create({ parentId: '2', title: 'A very long collection name that should still show its cloud icon at the end' });
  for (let i = 0; i < 3; i++) await chrome.bookmarks.create({ parentId: linked.id, title: `Link ${i}`, url: `https://example.test/${i}` });
  await chrome.storage.local.set({ raindropStatus: { connected: true, phase: 'idle', lastSyncAt: Date.now(), linkedFolderIds: [unsorted.id, linked.id, longOne.id], unsortedFolderId: unsorted.id } });
  return { local: local.id, linked: linked.id, unsorted: unsorted.id };
});
await page.reload();
await page.waitForSelector('.list-item[data-raindrop]');
const shot = name => page.screenshot({ path: `output/raindrop/${name}.png` });
const report = {};
report.cloudRows = await page.$$eval('.list-item[data-raindrop] .list-item-title', rows => rows.map(r => r.textContent));
report.status = await page.textContent('.breadcrumb-sync-status');
await shot('1-root');
// Context menu on the linked folder
await page.click(`.list-item[data-item-id="${seeded.linked}"]`, { button: 'right' });
report.linkedMenu = await page.$$eval('#context-menu .context-menu-item', items => items.filter(i => i.style.display !== 'none').map(i => i.textContent));
await shot('2-linked-menu');
await page.keyboard.press('Escape');
await page.click(`.list-item[data-item-id="${seeded.local}"]`, { button: 'right' });
report.localMenu = await page.$$eval('#context-menu .context-menu-item', items => items.filter(i => i.style.display !== 'none').map(i => i.textContent));
await page.keyboard.press('Escape');
await page.click(`.list-item[data-item-id="${seeded.unsorted}"]`, { button: 'right' });
report.unsortedMenu = await page.$$eval('#context-menu .context-menu-item', items => items.filter(i => i.style.display !== 'none').map(i => i.textContent));
await page.keyboard.press('Escape');
// Remove dialog
await page.click(`.list-item[data-item-id="${seeded.linked}"]`, { button: 'right' });
await page.click('#context-raindrop-remove');
await page.waitForSelector('#choice-modal-overlay.active');
report.dialog = await page.$$eval('#choice-modal-overlay .modal-title, #choice-modal-overlay .modal-text, #choice-modal-overlay button', els => els.map(e => e.textContent));
await shot('3-remove-dialog');
await page.keyboard.press('Escape');
report.dialogClosed = !(await page.$('#choice-modal-overlay.active'));
// More → Raindrop menu
await page.click('#more-toggle');
await page.waitForTimeout(250);
await shot('4-more-bar');
await page.click('#more-raindrop');
await page.waitForSelector('#raindrop-menu.active');
report.raindropMenu = await page.$$eval('#raindrop-menu .context-menu-item', items => items.map(i => i.textContent));
await shot('5-raindrop-menu');
await page.keyboard.press('Escape');
// Other statuses
for (const phase of ['syncing', 'error', 'signin', 'confirm']) {
  await page.evaluate(async phase => {
    const { raindropStatus } = await chrome.storage.local.get('raindropStatus');
    await chrome.storage.local.set({ raindropStatus: { ...raindropStatus, phase, error: 'Network down', pendingDeletion: { inBrowser: 73, inRaindrop: 0 } } });
  }, phase);
  await page.waitForTimeout(300);
  report[`status-${phase}`] = await page.textContent('.breadcrumb-sync-status');
  if (phase === 'confirm') {
    report.confirmDialogOpen = Boolean(await page.$('#choice-modal-overlay.active'));
    report.confirmDialog = await page.$$eval('#choice-modal-overlay .modal-title, #choice-modal-overlay .modal-text, #choice-modal-overlay button', els => els.map(e => e.textContent));
    await shot('6-confirm-dialog');
    await page.keyboard.press('Escape');
  }
}
// Disconnected: no clouds, no status
await page.evaluate(() => chrome.storage.local.set({ raindropStatus: { connected: false, phase: 'idle', linkedFolderIds: [] } }));
await page.waitForTimeout(300);
report.disconnectedClouds = await page.$$eval('.list-item[data-raindrop]', rows => rows.length);
report.disconnectedStatus = await page.$('.breadcrumb-sync-status') !== null;
await page.click(`.list-item[data-item-id="${seeded.local}"]`, { button: 'right' });
report.disconnectedMenu = await page.$$eval('#context-menu .context-menu-item', items => items.filter(i => i.style.display !== 'none').map(i => i.textContent));
console.log(JSON.stringify(report, null, 2));
await context.close();
