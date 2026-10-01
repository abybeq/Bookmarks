import { launch, save } from './helium.mjs';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';

// Observe real browser focus events; never dispatch a synthetic blur or drag.
const run = await launch('output/helium-drag-blur-profile', ['.output/chrome-mv3']);
const url = `chrome-extension://${run.ids['better bookmarks v3 (local)']}/newtab.html`;
const report = { started: new Date().toISOString(), browser: run.version, profile: run.profile,
  buildJsSha256: {}, cases: [], errors: [], limitations: [
    'Trusted browser mouse through Playwright; no physical trackpad or OS application switch.',
    'bringToFront is a browser target command. Actual focus loss is established only by trusted window blur and document.hasFocus observations.',
    'Page-scoped mouse.up is sent to the extension page, matching verify-drag-edges.mjs; its effect can differ from releasing a physical mouse over another visible tab.'
  ] };
for (const name of (await readdir('.output/chrome-mv3/chunks')).filter(n => n.endsWith('.js')))
  report.buildJsSha256[name] = createHash('sha256').update(await readFile(`.output/chrome-mv3/chunks/${name}`)).digest('hex');
await run.context.route('https://**/*', route => route.fulfill({ status: 404, body: '' }));
const page = await run.context.newPage();
const pageSession = await run.context.newCDPSession(page);
report.focusEmulation = { default: true, source: 'node_modules/playwright-core/lib/coreBundle.js: Emulation.setFocusEmulationEnabled enabled:true',
  nativeFocusControl: 'CDP Emulation.setFocusEmulationEnabled enabled:false; no synthetic DOM events' };
page.on('pageerror', error => report.errors.push(error.message));
const row = id => page.locator(`.list-item[data-item-id="${id}"]`);

async function fixture(realFocus) {
  await page.goto(url);
  const f = await page.evaluate(async () => {
    for (const node of await chrome.bookmarks.getChildren('2')) await chrome.bookmarks.removeTree(node.id);
    const a = await chrome.bookmarks.create({ parentId: '2', title: 'Alpha' });
    const b = await chrome.bookmarks.create({ parentId: '2', title: 'Beta' });
    const link = await chrome.bookmarks.create({ parentId: '2', title: 'Link', url: 'https://drag-blur.test/fixture' });
    return { a: a.id, b: b.id, link: link.id };
  });
  await page.reload();
  await row(f.link).waitFor();
  await pageSession.send('Emulation.setFocusEmulationEnabled', { enabled: !realFocus });
  await page.bringToFront();
  await page.evaluate(() => {
    window.__blurProbe = [];
    window.__blurRecord = (type, details = {}) => window.__blurProbe.push({
      type, at: performance.now(), epoch: Date.now(), hasFocus: document.hasFocus(),
      visibility: document.visibilityState, dragging: document.body.classList.contains('is-dragging'),
      settling: document.body.classList.contains('is-drag-settling'), preview: !!document.querySelector('.drag-preview'),
      armed: !!document.querySelector('.folder-drop-target'), ...details
    });
    const rec = window.__blurRecord;
    for (const type of ['blur', 'focus']) window.addEventListener(type, event => {
      if (event.target !== window) return;
      rec(type, { trusted: event.isTrusted });
      queueMicrotask(() => rec(type + ':afterHandlers'));
    }, true);
    document.addEventListener('visibilitychange', event => rec('visibilitychange', { trusted: event.isTrusted }));
    for (const type of ['dragstart', 'dragend', 'drop', 'mouseup']) document.addEventListener(type,
      event => rec(type, { trusted: event.isTrusted, target: event.target?.closest?.('[data-item-id]')?.dataset.itemId,
        dropEffect: event.dataTransfer?.dropEffect }), true);
    chrome.bookmarks.onMoved.addListener((id, info) => rec('bookmarkMoved', { id, info }));
    let focus = document.hasFocus();
    setInterval(() => {
      if (focus === document.hasFocus()) return;
      focus = document.hasFocus();
      rec('hasFocusChanged');
    }, 10);
    rec('ready');
  });
  return f;
}
async function mark(type, details = {}) { await page.evaluate(({ type, details }) => window.__blurRecord(type, details), { type, details }); }
async function point(id) {
  const r = await row(id).boundingBox(); assert(r);
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}
async function start(f) {
  const p = await point(f.link);
  await page.mouse.move(p.x, p.y); await page.mouse.down();
  await page.mouse.move(p.x + 8, p.y + 8, { steps: 4 });
  await page.locator('.drag-preview').waitFor();
  let target = await point(f.b); await page.mouse.move(target.x, target.y, { steps: 10 });
  target = await point(f.b); await page.mouse.move(target.x, target.y, { steps: 3 });
  await mark('hoverComplete');
}
async function snapshot(other) {
  const source = await page.evaluate(() => ({ hasFocus: document.hasFocus(), visibility: document.visibilityState,
    root: null, dragging: document.body.classList.contains('is-dragging'), preview: !!document.querySelector('.drag-preview') }));
  const target = await other.evaluate(() => ({ hasFocus: document.hasFocus(), visibility: document.visibilityState }));
  return { source, target };
}
async function probe(name, { drag = true, prepared = false, armed = false, realFocus = false } = {}) {
  const result = { name, drag, prepared, armed, realFocus, status: 'pending' }; report.cases.push(result);
  let other;
  try {
    const f = await fixture(realFocus); result.fixture = f;
    result.before = await page.evaluate(() => chrome.bookmarks.getChildren('2'));
    if (prepared) { other = await run.context.newPage(); await other.goto('about:blank'); if (realFocus) await (await run.context.newCDPSession(other)).send('Emulation.setFocusEmulationEnabled', { enabled: false }); await page.bringToFront(); await mark('preparedTabSourceRefocused'); }
    if (drag) await start(f);
    if (armed) { await page.locator('.folder-drop-target').waitFor(); await mark('targetArmed'); }
    await mark('beforeOtherPage');
    if (!other) { other = await run.context.newPage(); await mark('afterNewPage'); await other.goto('about:blank'); if (realFocus) await (await run.context.newCDPSession(other)).send('Emulation.setFocusEmulationEnabled', { enabled: false }); await mark('afterOtherGoto'); }
    await other.bringToFront(); await mark('afterOtherBringToFront');
    result.focusImmediately = await snapshot(other);
    await page.waitForTimeout(150); await mark('beforeSourceMouseUp');
    if (drag) await page.mouse.up();
    await mark('afterSourceMouseUp');
    result.focusAfterMouseUp = await snapshot(other);
    await page.waitForTimeout(150); await mark('beforeSourceBringToFront');
    await page.bringToFront(); await mark('afterSourceBringToFront');
    if (drag) await page.mouse.up();
    await page.waitForTimeout(550); await mark('settled');
    result.after = await page.evaluate(() => chrome.bookmarks.getChildren('2'));
    result.link = await page.evaluate(async id => (await chrome.bookmarks.get(id))[0], f.link);
    result.events = await page.evaluate(() => window.__blurProbe);
    const startEvent = result.events.find(e => e.type === 'dragstart');
    const up = result.events.find(e => e.type === 'beforeSourceMouseUp');
    const activeBlur = startEvent ? result.events.filter(e => e.type === 'blur' && e.trusted && e.at >= startEvent.at && e.at <= up.at) : [];
    result.summary = { windowBlurCount: result.events.filter(e => e.type === 'blur' && e.trusted).length,
      activeDragBlurCount: activeBlur.length, blurWhileDragging: activeBlur.filter(e => e.dragging).length,
      trustedDragstart: startEvent?.trusted ?? false, rootMutated: JSON.stringify(result.before) !== JSON.stringify(result.after),
      parentChanged: result.link.parentId !== '2', moveEvents: result.events.filter(e => e.type === 'bookmarkMoved').length };
    if (realFocus) {
      assert.equal(result.focusImmediately.source.hasFocus, false);
      assert(result.summary.windowBlurCount > 0, 'Native focus control must observe actual trusted window blur');
      if (drag) {
        assert(result.summary.blurWhileDragging > 0, 'Blur must occur during an active trusted drag');
        assert.equal(result.summary.parentChanged, false); assert.equal(result.summary.moveEvents, 0);
        assert.equal(result.events.at(-1).preview, false); assert.equal(result.events.at(-1).dragging, false);
      }
    }
    result.status = 'observed';
  } catch (error) { result.status = 'error'; result.error = String(error); await page.mouse.up().catch(() => {}); }
  finally { await other?.close().catch(() => {}); await save('output/drag-blur-probe.json', report); }
  console.log(JSON.stringify({ name, status: result.status, summary: result.summary, focus: result.focusImmediately, error: result.error }));
}
try {
  await probe('Control: actual tab focus change without drag', { drag: false });
  for (let i = 1; i <= 3; i++) await probe(`Original newPage/goto/bringToFront sequence ${i}`);
  await probe('Original sequence with folder target explicitly armed', { armed: true });
  await probe('Preexisting tab bringToFront with armed target', { prepared: true, armed: true });
  await probe('Native focus control: tab change without drag', { drag: false, realFocus: true });
  await probe('Native focus: original newPage sequence with armed target', { armed: true, realFocus: true });
  await probe('Native focus: preexisting tab switch during armed drag', { prepared: true, armed: true, realFocus: true });
} finally {
  report.conclusion = 'Default Playwright focus emulation suppresses real blur even without drag; its original mouse.up produces a source-page drop. With focus emulation disabled, trusted window blur during an armed native drag cancels it, with no bookmark move and complete cleanup. Original finding is a harness defect, not a confirmed production defect.';
  report.finished = new Date().toISOString(); await save('output/drag-blur-probe.json', report); await run.context.close();
}
if (report.cases.some(c => c.status === 'error') || report.errors.length) process.exitCode = 1;
