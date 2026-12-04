import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { launch, save, summary } from './helium.mjs';

const output = 'output/playwright/reorder-focus';
await mkdir(output, { recursive: true });
const run = await launch('output/helium-reorder-focus-profile', ['.output/chrome-mv3']);
const page = await run.context.newPage();
const report = { browser: run.version, profile: run.profile, cases: [], errors: [] };
await page.emulateMedia({ reducedMotion: 'no-preference' });
await page.addInitScript(() => {
  window.__reorderTimings = [];
  document.addEventListener('keydown', event => {
    if (!event.isTrusted || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const item = document.querySelector('.list-item.keyboard-focused');
    if (!item) return;
    const start = performance.now(), initial = item.offsetTop;
    const observe = () => {
      if (!item.isConnected || performance.now() - start > 1500) return;
      const grid = document.getElementById('items-grid');
      const y = item.getBoundingClientRect().top - grid.getBoundingClientRect().top;
      const highlight = getComputedStyle(grid, '::after');
      if (item.offsetTop !== initial && !item.getAnimations().length &&
          highlight.opacity === '1' && Math.abs(new DOMMatrix(highlight.transform).m42 - y) < 1) {
        window.__reorderTimings.push(performance.now() - start);
      } else requestAnimationFrame(observe);
    };
    requestAnimationFrame(observe);
  }, true);
});
page.on('pageerror', error => report.errors.push(String(error)));
await run.context.route('https://**/*', route => route.fulfill({ status: 404, body: '' }));
const url = `chrome-extension://${run.ids['better bookmarks v3 (local)']}/newtab.html`;
const focused = () => page.locator('.list-item.keyboard-focused');
async function settledFocus(id) {
  await page.waitForFunction(id => {
    const row = document.querySelector('.list-item.keyboard-focused');
    return row?.dataset.itemId === id && ![...document.querySelectorAll('.list-item')].some(row => row.getAnimations().length);
  }, id);
  // Include the highlight's CSS transition, not only the row animation.
  await page.waitForTimeout(220);
  const geometry = await page.evaluate(() => {
    const grid = document.getElementById('items-grid');
    const row = document.querySelector('.list-item.keyboard-focused');
    const rect = row.getBoundingClientRect(), parent = grid.getBoundingClientRect();
    const highlight = getComputedStyle(grid, '::after');
    return { id: row.dataset.itemId, rowY: rect.top - parent.top,
      highlightY: new DOMMatrix(highlight.transform).m42, opacity: highlight.opacity,
      height: parseFloat(highlight.height) };
  });
  assert.equal(geometry.id, id);
  assert.equal(geometry.opacity, '1');
  assert(Math.abs(geometry.rowY - geometry.highlightY) < 1, JSON.stringify(geometry));
  assert.equal(geometry.height, 40);
  return geometry;
}
try {
  await page.goto(url);
  const ids = await page.evaluate(async () => {
    for (const node of await chrome.bookmarks.getChildren('2')) await chrome.bookmarks.removeTree(node.id);
    const ids = [];
    for (let index = 0; index < 3; index++) ids.push((await chrome.bookmarks.create({ parentId: '2', title: `Focus folder ${index}` })).id);
    for (let index = 0; index < 4; index++) ids.push((await chrome.bookmarks.create({ parentId: '2', title: `Focus link ${index}`, url: `https://focus.test/${index}` })).id);
    return ids;
  });
  await page.reload();
  await page.locator('.list-item').last().waitFor();
  await page.mouse.move(20, 20);
  async function test(name, callback) {
    const result = { name, status: 'pass' };
    try { result.geometry = await callback(); }
    catch (error) { result.status = 'fail'; result.error = String(error); }
    report.cases.push(result);
    await page.screenshot({ path: `${output}/${report.cases.length}.png` });
    console.log(result);
  }
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await test('Folder: Option+Down keeps highlight on moved row', async () => {
    await page.keyboard.press('Alt+ArrowDown');
    return settledFocus(ids[1]);
  });
  await test('Folder: Option+Up returns highlight to row', async () => {
    await page.keyboard.press('Alt+ArrowUp');
    return settledFocus(ids[1]);
  });
  await page.keyboard.press('Meta+ArrowDown');
  await test('Link: repeated Option+Down keeps highlight on same bookmark', async () => {
    const id = await focused().getAttribute('data-item-id');
    for (let index = 0; index < 3; index++) {
      await page.keyboard.press('Alt+ArrowDown');
      await settledFocus(id);
    }
    return settledFocus(id);
  });
  await test('Boundary: Option+Down preserves highlight without a move', async () => {
    const id = await focused().getAttribute('data-item-id');
    await page.keyboard.press('Alt+ArrowDown');
    return settledFocus(id);
  });
  await test('Selected group: Option+Up retains selection and focus', async () => {
    await page.keyboard.press('Shift+ArrowUp');
    const id = await focused().getAttribute('data-item-id');
    const selected = await page.locator('.list-item.selected').evaluateAll(rows => rows.map(row => row.dataset.itemId));
    await page.keyboard.press('Alt+ArrowUp');
    const geometry = await settledFocus(id);
    assert.deepEqual(await page.locator('.list-item.selected').evaluateAll(rows => rows.map(row => row.dataset.itemId)), selected);
    return geometry;
  });
  await test('Reduced motion: Option+Down retains focused row without animation', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const id = await focused().getAttribute('data-item-id');
    await page.keyboard.press('Alt+ArrowDown');
    return settledFocus(id);
  });
  report.reorderSettledMs = summary(await page.evaluate(() => window.__reorderTimings));
  console.log('Trusted Option+arrow → row and highlight settled (ms):', report.reorderSettledMs);
} finally {
  await save(`${output}/report.json`, report);
  await run.context.close();
}
if (report.cases.some(test => test.status === 'fail') || report.errors.length) process.exitCode = 1;
