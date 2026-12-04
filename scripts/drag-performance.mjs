import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import { launch, seed, save, summary, comparisonVariants } from './helium.mjs';

// Run only after production builds are complete and other Helium measurements have stopped.
const repetitions = Number(process.env.BB_DRAG_REPETITIONS || 12);
assert(Number.isInteger(repetitions) && repetitions > 0);
const datasets = [[50, 'flat'], [1000, 'flat'], [10000, 'large-flat']]
  .filter(([count, shape]) => !process.env.BB_DRAG_DATASET || process.env.BB_DRAG_DATASET === `${count}:${shape}`);
assert(datasets.length, 'Unknown BB_DRAG_DATASET');
const variants = comparisonVariants();
const run = await launch(`output/helium-drag-performance-${Date.now()}`, variants.map(v => v.path));
const report = {
  browser: run.version,
  profile: run.profile,
  device: { platform: process.platform, arch: process.arch, cpu: execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim() },
  repetitions,
  method: 'Headed isolated Helium, paired production extension pages, alternating version order each repetition. Single root link and selected adjacent pair move after the fourth root link using native mouse input. The page capture listener timestamps the trusted native drop, then its rAF observer waits for drag classes, preview, placeholder and group expansion to clear and adds two more animation frames. Host mouse command/IPC latency and data restoration are outside the measured interval. Complete native order and trusted dragstart/drop are required before accepting a sample. Same fixture and original order restored before every gesture; fresh page and all three keyboard listeners ready before input. Favicons consistently return 404; reduced motion disabled.',
  datasets: [], errors: []
};
report.buildJsSha256={};
for(const name of (await readdir('.output/chrome-mv3/chunks')).filter(name=>name.endsWith('.js')))report.buildJsSha256[name]=createHash('sha256').update(await readFile(`.output/chrome-mv3/chunks/${name}`)).digest('hex');

// Both versions use the same drag body classes and settlement overlay selectors.
function instrumentPage() {
  window.__keyboardListeners = 0;
  const add = Document.prototype.addEventListener;
  Document.prototype.addEventListener = function (type, ...args) {
    if (type === 'keydown') window.__keyboardListeners++;
    return add.call(this, type, ...args);
  };
  window.__dragTiming = { events: [], drop: 0, end: 0 };
  document.addEventListener('dragstart', event => {
    window.__dragTiming.events.push({ type: event.type, trusted: event.isTrusted });
  }, true);
  document.addEventListener('drop', event => {
    window.__dragTiming.events.push({ type: event.type, trusted: event.isTrusted });
    if (!event.isTrusted) return;
    window.__dragTiming.drop = performance.now();
    const settled = () => {
      if (document.body.classList.contains('is-dragging') || document.body.classList.contains('is-drag-settling') ||
          document.querySelector('.drag-preview,.drag-placeholder,.multi-drop-expansion')) {
        requestAnimationFrame(settled);
        return;
      }
      requestAnimationFrame(() => requestAnimationFrame(() => { window.__dragTiming.end = performance.now(); }));
    };
    requestAnimationFrame(settled);
  }, true);
}
async function point(page, id, edge = 'center') {
  const box = await page.locator(`.list-item[data-item-id="${id}"]`).boundingBox();
  assert(box, `Missing drag row ${id}`);
  return { x: box.x + box.width / 2, y: box.y + (edge === 'after' ? box.height - 2 : box.height / 2) };
}
async function drag(page, sourceId, targetId) {
  const source = await point(page, sourceId);
  await page.mouse.move(source.x, source.y);
  await page.mouse.down();
  await page.mouse.move(source.x + 8, source.y + 8, { steps: 4 });
  await page.waitForSelector('.drag-preview');
  const target = await point(page, targetId, 'after');
  await page.mouse.move(target.x, target.y, { steps: 10 });
  // The source gap can change target geometry; finish at its current trailing edge.
  const stable = await point(page, targetId, 'after');
  await page.mouse.move(stable.x, stable.y, { steps: 3 });
  await page.mouse.up();
  await page.waitForFunction(() => window.__dragTiming.end > window.__dragTiming.drop && window.__dragTiming.drop > 0, null, { timeout: 30000 });
  return page.evaluate(() => ({ ...window.__dragTiming, duration: window.__dragTiming.end - window.__dragTiming.drop }));
}
async function restoreOrder(worker, originalIds) {
  await worker.evaluate(async ids => {
    const order = (await chrome.bookmarks.getChildren('2')).map(node => node.id);
    const liveIds = new Set(order);
    if (order.length !== ids.length || ids.some(id => !liveIds.has(id))) throw Error('Fixture nodes changed unexpectedly');
    // Persist only changed positions and always move later to earlier, matching Chrome index rules.
    for (let index = 0; index < ids.length; index++) {
      if (order[index] === ids[index]) continue;
      const oldIndex = order.indexOf(ids[index]);
      await chrome.bookmarks.move(ids[index], { parentId: '2', index });
      order.splice(oldIndex, 1);
      order.splice(index, 0, ids[index]);
    }
  }, originalIds);
}

try {
  await run.context.route('https://a.favicon.im/**', route => route.fulfill({ status: 404, body: '' }));
  const worker = run.context.serviceWorkers().find(candidate => new URL(candidate.url()).hostname === variants[1].id);
  assert(worker, 'V3 test service worker unavailable');
  for (const [count, shape] of datasets) {
    await seed(worker, count, shape);
    const root = await worker.evaluate(() => chrome.bookmarks.getChildren('2'));
    const originalIds = root.map(node => node.id);
    const links = root.filter(node => node.url).map(node => node.id);
    const dataset = { count, shape, visibleRows: root.length, versions: Object.fromEntries(variants.map(variant => [variant.name, { single: [], pair: [] }])) };
    report.datasets.push(dataset);
    for (let iteration = 0; iteration < repetitions; iteration++) {
      for (const variant of iteration % 2 ? [...variants].reverse() : variants) {
        for (const scenario of ['single', 'pair']) {
          await restoreOrder(worker, originalIds);
          const page = await run.context.newPage();
          page.on('pageerror', error => report.errors.push({ count, shape, variant: variant.name, scenario, error: error.message }));
          try {
            await page.emulateMedia({ reducedMotion: 'no-preference' });
            await page.addInitScript(instrumentPage);
            await page.goto(`chrome-extension://${variant.id}/newtab.html`);
            await page.waitForFunction(expected => document.querySelectorAll('#items-grid .list-item[data-item-id]').length === expected &&
              window.__keyboardListeners >= 3 && getComputedStyle(document.body).visibility === 'visible', root.length, { timeout: 60000 });
            if (scenario === 'pair') {
              await page.locator(`[data-item-id="${links[0]}"]`).click({ modifiers: ['Shift'] });
              await page.locator(`[data-item-id="${links[1]}"]`).click({ modifiers: ['Shift'] });
              assert.equal(await page.locator('.list-item.selected').count(), 2);
            }
            const measured = await drag(page, links[0], links[3]);
            assert(measured.events.some(event => event.type === 'dragstart' && event.trusted), 'Native dragstart not observed');
            assert(measured.events.some(event => event.type === 'drop' && event.trusted), 'Native drop not observed');
            const movedIds = scenario === 'pair' ? links.slice(0, 2) : links.slice(0, 1);
            const expected = originalIds.filter(id => !movedIds.includes(id));
            expected.splice(expected.indexOf(links[3]) + 1, 0, ...movedIds);
            const actual = await worker.evaluate(async () => (await chrome.bookmarks.getChildren('2')).map(node => node.id));
            assert.deepEqual(actual, expected, 'Native saved order differs from intended drop');
            dataset.versions[variant.name][scenario].push({ iteration, duration: measured.duration, events: measured.events });
            console.log(`${count}:${shape} ${variant.name} ${scenario} ${iteration + 1}/${repetitions}: ${measured.duration.toFixed(2)} ms`);
          } catch (error) {
            report.errors.push({ count, shape, variant: variant.name, scenario, iteration, error: String(error) });
            throw error;
          } finally { await page.mouse.up().catch(() => {}); await page.close(); await save(process.env.BB_DRAG_OUTPUT || 'output/drag-performance.json', report); }
        }
      }
    }
    for (const variant of variants) {
      const samples = dataset.versions[variant.name];
      samples.summary = Object.fromEntries(['single', 'pair'].map(scenario => [scenario, summary(samples[scenario].map(sample => sample.duration))]));
      console.log(`${count}:${shape} ${variant.name}`, samples.summary);
    }
    await save(process.env.BB_DRAG_OUTPUT || 'output/drag-performance.json', report);
  }
} finally { await save(process.env.BB_DRAG_OUTPUT || 'output/drag-performance.json', report); await run.context.close(); }
if (report.errors.length) process.exitCode = 1;
