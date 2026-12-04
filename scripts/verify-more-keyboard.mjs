import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { launch, save } from './helium.mjs';

const output = 'output/playwright/more-keyboard';
await mkdir(output, { recursive: true });
const run = await launch('output/helium-more-keyboard-profile', ['.output/chrome-mv3']);
const base = `chrome-extension://${run.ids['better bookmarks v3 (local)']}/newtab.html`;
const report = {
  browser: run.version, profile: run.profile, started: new Date().toISOString(),
  method: 'Trusted keyboard and pointer input in headed Helium, isolated synthetic bookmarks only.',
  buildJsSha256: Object.fromEntries(await Promise.all(
    (await readdir('.output/chrome-mv3/chunks')).filter(name => name.endsWith('.js')).map(async name => [
      name, createHash('sha256').update(await readFile(`.output/chrome-mv3/chunks/${name}`)).digest('hex')
    ])
  )),
  cases: [], errors: [],
  limitations: ['Feedback activation is observed with a preventDefault listener to avoid opening a mail client. No message is sent.', 'Physical keyboard and screen reader output are not exercised.'],
};
const page = await run.context.newPage();
page.on('pageerror', error => report.errors.push(String(error)));
await run.context.route('https://**/*', route => route.fulfill({ status: 404, body: '' }));
const activeId = () => page.evaluate(() => document.activeElement?.id);
const focusedRow = () => page.locator('.list-item.keyboard-focused');
const toggle = page.locator('#more-toggle');
async function fixture({ empty = false, long = false } = {}) {
  await page.goto(base);
  await page.waitForFunction(() => getComputedStyle(document.body).visibility === 'visible');
  const ids = await page.evaluate(async ({ empty, long }) => {
    for (const root of ['1', '2']) for (const node of await chrome.bookmarks.getChildren(root)) await chrome.bookmarks.removeTree(node.id);
    await chrome.history.deleteAll();
    if (empty) return [];
    const folder = await chrome.bookmarks.create({ parentId: '2', title: 'Keyboard folder' });
    await chrome.bookmarks.create({ parentId: folder.id, title: 'Child link', url: 'https://child.test/' });
    const ids = [folder.id];
    for (let index = 0; index < (long ? 40 : 2); index++) {
      ids.push((await chrome.bookmarks.create({ parentId: '2', title: `Keyboard link ${index}`, url: `https://key.test/${index}` })).id);
    }
    return ids;
  }, { empty, long });
  await page.reload();
  await page.waitForFunction(count => document.querySelectorAll('.list-item').length === count && getComputedStyle(document.body).visibility === 'visible', ids.length);
  return ids;
}
async function test(name, callback, options) {
  const result = { name, status: 'pass' };
  const started = Date.now();
  try { await callback(await fixture(options)); }
  catch (error) {
    result.status = 'fail'; result.error = String(error.stack ?? error);
    result.state = await page.evaluate(() => ({ active: document.activeElement?.id, open: document.getElementById('more-bar').hasAttribute('data-open'), focused: [...document.querySelectorAll('.keyboard-focused')].map(item => ({ id: item.id, itemId: item.dataset.itemId })) }));
    await page.screenshot({ path: `${output}/failure-${report.cases.length}.png` });
  }
  result.ms = Date.now() - started; report.cases.push(result); console.log(result.status, name, result.error ?? '');
}
async function focusMore() {
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.press('Meta+ArrowDown');
  assert.equal(await activeId(), 'more-toggle');
}
async function openMore(key = 'Enter') {
  await page.keyboard.press(key);
  await page.locator('#more-bar[data-open]').waitFor();
  assert.equal(await activeId(), 'more-customize');
  // Retain focus after the visibility animation, not just in its first frame.
  await page.waitForTimeout(240);
  assert.equal(await activeId(), 'more-customize');
}

try {
  await test('Last list row → More → last row; bounded navigation and visible focus', async ids => {
    for (let index = 0; index < ids.length; index++) await page.keyboard.press('ArrowDown');
    assert.equal(await focusedRow().getAttribute('data-item-id'), ids.at(-1));
    await page.keyboard.press('ArrowDown');
    assert.equal(await activeId(), 'more-toggle');
    assert.equal(await focusedRow().count(), 0);
    assert(await toggle.evaluate(element => element.classList.contains('keyboard-focused')));
    const focusedBackground = await toggle.evaluate(element => getComputedStyle(element).backgroundColor);
    assert.notEqual(focusedBackground, 'rgba(0, 0, 0, 0)');
    await page.screenshot({ path: `${output}/more-focused.png` });
    await page.keyboard.press('ArrowDown'); assert.equal(await activeId(), 'more-toggle');
    await page.keyboard.press('ArrowUp'); assert.equal(await focusedRow().getAttribute('data-item-id'), ids.at(-1));
    assert.notEqual(await activeId(), 'more-toggle');
  });
  await test('Cmd group jumps include More and return to the prior group', async ids => {
    await focusMore();
    await page.keyboard.press('Meta+ArrowDown'); assert.equal(await activeId(), 'more-toggle');
    await page.keyboard.press('Meta+ArrowUp'); assert.equal(await focusedRow().getAttribute('data-item-id'), ids[1]);
    await page.keyboard.press('Meta+ArrowUp'); assert.equal(await focusedRow().getAttribute('data-item-id'), ids[0]);
  });
  await test('Enter/Space/Right open; Escape restores More; arrows wrap and Home/End work', async ids => {
    await focusMore();
    for (const key of ['Enter', 'Space', 'ArrowRight']) {
      await openMore(key);
      for (const [pressed, expected] of [
        ['ArrowRight', 'more-import'], ['ArrowDown', 'more-export'], ['ArrowDown', 'more-feedback'],
        ['ArrowDown', 'more-customize'], ['ArrowLeft', 'more-feedback'], ['ArrowUp', 'more-export'],
        ['Home', 'more-customize'], ['End', 'more-feedback'],
      ]) {
        await page.keyboard.press(pressed); assert.equal(await activeId(), expected);
        assert.equal(await focusedRow().count(), 0);
      }
      await page.keyboard.press('Escape');
      await page.waitForTimeout(240);
      assert.equal(await activeId(), 'more-toggle');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    }
    await page.keyboard.press('ArrowUp'); assert.equal(await focusedRow().getAttribute('data-item-id'), ids.at(-1));
  });
  await test('Tab and Shift+Tab navigate all four menu actions', async () => {
    await focusMore(); await openMore();
    for (const expected of ['more-import', 'more-export', 'more-feedback']) {
      await page.keyboard.press('Tab'); assert.equal(await activeId(), expected);
    }
    for (const expected of ['more-export', 'more-import', 'more-customize']) {
      await page.keyboard.press('Shift+Tab'); assert.equal(await activeId(), expected);
    }
  });
  await test('Customize activation and theme Escape/Enter return focus to More', async () => {
    await focusMore(); await openMore();
    await page.keyboard.press('Enter');
    await page.locator('#theme-picker.active').waitFor();
    assert(await page.locator('.theme-option:focus').count());
    await page.keyboard.press('Escape'); assert.equal(await activeId(), 'more-toggle');
    await openMore(); await page.keyboard.press('Space');
    await page.locator('#theme-picker.active').waitFor();
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter');
    assert.equal(await page.locator('#theme-picker.active').count(), 0);
    assert.equal(await activeId(), 'more-toggle');
  });
  await test('Import and Export activate from keyboard and return focus', async () => {
    await focusMore(); await openMore(); await page.keyboard.press('ArrowDown');
    const choosing = page.waitForEvent('filechooser');
    await page.keyboard.press('Enter'); await (await choosing).setFiles([]);
    assert.equal(await activeId(), 'more-toggle');
    await openMore(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
    const downloading = page.waitForEvent('download');
    await page.keyboard.press('Space');
    const download = await downloading;
    await download.saveAs(`${output}/${download.suggestedFilename()}`);
    assert.equal(await activeId(), 'more-toggle');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  });
  await test('Feedback responds to Space and Enter without opening a mail client', async () => {
    await page.evaluate(() => {
      window.__feedbackActivations = 0;
      document.getElementById('more-feedback').addEventListener('click', event => {
        event.preventDefault(); window.__feedbackActivations++;
      });
    });
    await focusMore();
    for (const key of ['Space', 'Enter']) {
      await openMore(); await page.keyboard.press('End'); await page.keyboard.press(key);
      assert.equal(await activeId(), 'more-toggle');
    }
    assert.equal(await page.evaluate(() => window.__feedbackActivations), 2);
  });
  await test('Search More skips hidden actions and Escape leaves search open', async () => {
    await page.keyboard.type('Keyboard link');
    await page.locator('#search-bar.active').waitFor();
    const count = await page.locator('.list-item').count();
    for (let index = 0; index < count + 1; index++) await page.keyboard.press('ArrowDown');
    assert.equal(await activeId(), 'more-toggle');
    await openMore();
    assert.equal(await page.locator('#more-import').isVisible(), false);
    assert.equal(await page.locator('#more-export').isVisible(), false);
    await page.keyboard.press('ArrowRight'); assert.equal(await activeId(), 'more-feedback');
    await page.keyboard.press('ArrowRight'); assert.equal(await activeId(), 'more-customize');
    await page.keyboard.press('Tab'); assert.equal(await activeId(), 'more-feedback');
    await page.keyboard.press('Shift+Tab'); assert.equal(await activeId(), 'more-customize');
    await page.keyboard.press('Escape'); assert.equal(await activeId(), 'more-toggle');
    assert.equal(await page.locator('#search-bar.active').count(), 1);
    await page.keyboard.press('ArrowUp');
    assert.equal(await focusedRow().count(), 1);
    assert.equal(await activeId(), 'search-input');
  });
  await test('Mouse opening hands arrows to menu; outside click closes it', async () => {
    await toggle.click(); await page.keyboard.press('ArrowRight'); assert.equal(await activeId(), 'more-customize');
    await page.keyboard.press('ArrowRight'); assert.equal(await activeId(), 'more-import');
    await page.mouse.click(40, 600);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await page.keyboard.press('ArrowDown'); assert.equal(await focusedRow().count(), 1);
  });
  await test('Empty folder still offers More keyboard navigation', async () => {
    await page.keyboard.press('ArrowDown'); assert.equal(await activeId(), 'more-toggle');
    await openMore(); await page.keyboard.press('Escape');
    assert.equal(await activeId(), 'more-toggle');
    await page.keyboard.press('Escape'); assert.notEqual(await activeId(), 'more-toggle');
    assert.equal(await toggle.evaluate(element => element.classList.contains('keyboard-focused')), false);
  }, { empty: true });
  await test('More in a child folder: first Escape closes menu, next returns to parent', async ids => {
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    await page.waitForURL(`${base}#folder/${ids[0]}`);
    await page.keyboard.press('ArrowDown'); assert.equal(await activeId(), 'more-toggle');
    await openMore(); await page.keyboard.press('Escape');
    assert.equal(page.url(), `${base}#folder/${ids[0]}`);
    await page.keyboard.press('Escape'); await page.waitForURL(base);
    assert.equal(await focusedRow().getAttribute('data-item-id'), ids[0]);
  });
  await test('Long-list scroll remains unchanged on fixed More; Up reveals last row', async ids => {
    for (let index = 0; index < ids.length; index++) await page.keyboard.press('ArrowDown');
    const scroll = await page.evaluate(() => scrollY);
    assert(scroll > 0);
    await page.keyboard.press('ArrowDown'); assert.equal(await activeId(), 'more-toggle');
    assert.equal(await page.evaluate(() => scrollY), scroll);
    await openMore(); await page.screenshot({ path: `${output}/more-menu-focused.png` });
    await page.keyboard.press('Escape'); await page.keyboard.press('ArrowUp');
    assert.equal(await focusedRow().getAttribute('data-item-id'), ids.at(-1));
    const rect = await focusedRow().boundingBox(); assert(rect.y >= 139 && rect.y + rect.height <= 853);
  }, { long: true });
} finally {
  report.finished = new Date().toISOString();
  await run.context.close();
  await save('docs/evidence/more-keyboard.json', report);
}
assert.deepEqual(report.errors, []);
if (report.cases.some(result => result.status !== 'pass')) process.exitCode = 1;
