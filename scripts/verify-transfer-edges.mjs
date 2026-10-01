import { launch, save } from './helium.mjs';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';

// Fresh isolated profile also avoids carrying download state across reruns.
const run = await launch(`output/helium-transfer-edges-profile-${Date.now()}`, ['.output/chrome-mv3']);
const url = `chrome-extension://${run.ids['better bookmarks v3 (local)']}/newtab.html`;
const report = { started: new Date().toISOString(), browser: run.version, profile: run.profile,
  buildJsSha256: {}, cases: [], errors: [], limitations: [
    'Only synthetic native bookmarks; actual browser chooser and downloaded HTML are used.',
    'Empty filechooser.setFiles([]) is an empty selection, not proof of clicking Cancel in a native OS dialog.',
    'Refused-read case injects page API failures and disables tree snapshot reads to exercise native nested getChildren; not an actual permission revocation.',
    'No repetition of previously proven full import/export roundtrip or captured-destination delay cases.'
  ] };
try { const previous = JSON.parse(await readFile('docs/evidence/transfer-edges.json', 'utf8')); report.previousRuns = [previous]; } catch { /* First run has no previous evidence. */ }
for (const name of (await readdir('.output/chrome-mv3/chunks')).filter(n => n.endsWith('.js')))
  report.buildJsSha256[name] = createHash('sha256').update(await readFile(`.output/chrome-mv3/chunks/${name}`)).digest('hex');
await run.context.route('https://**/*', route => route.fulfill({ status: 404, body: '' }));
const worker = run.context.serviceWorkers().find(w => new URL(w.url()).hostname === run.ids['better bookmarks v3 (local)']);
assert(worker);
let page;
const row = id => page.locator(`.list-item[data-item-id="${id}"]`);
const notices = () => page.locator('.paste-notification').allTextContents();
const children = id => worker.evaluate(id => chrome.bookmarks.getChildren(id), id);
const tree = () => worker.evaluate(() => chrome.bookmarks.getTree());
const nodeData = nodes => nodes.map(({ dateGroupModified: _modified, ...node }) => node);
async function poll(fn, name) { for (let i = 0; i < 100; i++) { if (await fn()) return; await page.waitForTimeout(35); } throw Error(name); }
async function fixture(refuseTree = false) {
  await page?.close();
  const f = await worker.evaluate(async () => {
    for (const n of await chrome.bookmarks.getChildren('2')) await chrome.bookmarks.removeTree(n.id);
    const a = await chrome.bookmarks.create({ parentId: '2', title: 'Alpha & "<Beta>" / café' });
    const b = await chrome.bookmarks.create({ parentId: '2', title: 'Alternate destination' });
    const direct = await chrome.bookmarks.create({ parentId: a.id, title: 'A & "<direct>"', url: 'https://transfer.test/path?one=1&two=2' });
    const nested = await chrome.bookmarks.create({ parentId: a.id, title: 'Nested & <Folder>' });
    const inner = await chrome.bookmarks.create({ parentId: nested.id, title: 'Inner "<&>"', url: 'https://inside.test/?x=1&y=2' });
    const outside = await chrome.bookmarks.create({ parentId: b.id, title: 'Outside must stay', url: 'https://outside.test/' });
    return { a: a.id, b: b.id, direct: direct.id, nested: nested.id, inner: inner.id, outside: outside.id };
  });
  page = await run.context.newPage(); page.on('pageerror', e => report.errors.push(e.message));
  if (refuseTree) await page.addInitScript(() => {
    chrome.bookmarks.getTree = async () => { throw Error('Controlled tree snapshot read refusal'); };
    const read = chrome.bookmarks.getChildren.bind(chrome.bookmarks);
    window.__transferReadAttempts = [];
    chrome.bookmarks.getChildren = async id => {
      window.__transferReadAttempts.push({ id, refused: id === window.__refuseExportFolder });
      if (id === window.__refuseExportFolder) throw Error('Controlled nested export read refusal');
      return read(id);
    };
  });
  await page.goto(url); await row(f.b).waitFor(); return f;
}
async function chooser() {
  await page.locator('#more-toggle').click(); const pending = page.waitForEvent('filechooser');
  await page.locator('#more-import').click(); return pending;
}
async function upload(html, name = 'same-file.html') {
  await (await chooser()).setFiles({ name, mimeType: 'text/html', buffer: Buffer.from(html) });
}
async function exportDownload(name) {
  const pending = page.waitForEvent('download'); await page.locator('#more-toggle').click(); await page.locator('#more-export').click();
  const download = await pending; const path = `output/transfer-${name}.html`; await download.saveAs(path);
  return { filename: download.suggestedFilename(), path, html: await readFile(path, 'utf8') };
}
const scheduled = [];
function test(name, proves, fn, refuseTree = false) { scheduled.push({ name, proves, fn, refuseTree }); }
async function runTest({ name, proves, fn, refuseTree }) {
  const c = { name, proves, status: 'pending' }; report.cases.push(c);
  try { c.evidence = await fn(await fixture(refuseTree)); c.status = 'pass'; }
  catch (error) { c.error = String(error); c.status = c.error.includes('Target page, context or browser has been closed') ? 'incomplete' : 'fail'; await page.screenshot({ path: `output/transfer-edge-${report.cases.length}.png` }).catch(() => {}); }
  console.log(`${c.status}: ${name}${c.error ? ' ' + c.error : ''}`); await save('docs/evidence/transfer-edges.json', report);
}
try {
  await test('Empty chooser selection is safe and the exact same filename can be imported twice',
    ['Empty selection writes nothing', 'Input resets to empty after each successful import', 'Second selection of identical filename triggers exactly one further import'], async f => {
      const before = await tree(); await (await chooser()).setFiles([]); await page.waitForTimeout(150);
      assert.deepEqual(await tree(), before); assert.equal(await page.locator('#import-file-input').inputValue(), '');
      const html = '<DL><DT><A HREF="https://repeat.test/one">Repeat once</A></DL>';
      await upload(html); await poll(async () => (await children('2')).filter(n => n.title === 'Repeat once').length === 1, 'first import');
      assert.equal(await page.locator('#import-file-input').inputValue(), '');
      await upload(html); await poll(async () => (await children('2')).filter(n => n.title === 'Repeat once').length === 2, 'second identical file import');
      assert.equal(await page.locator('#import-file-input').inputValue(), '');
      assert.equal((await children(f.a)).length, 2); assert.equal((await children(f.b)).length, 1);
      return { filename: 'same-file.html', imports: (await children('2')).filter(n => n.title === 'Repeat once').map(n => n.id), inputValue: '' };
    });
  await test('Ordinary wrapper is preserved inside the alternate current folder',
    ['Ordinary wrapper creates a folder rather than flattening', 'Nested links retain special characters', 'Only current alternate destination receives new nodes'], async f => {
      const rootBefore = await children('2'), alphaBefore = await children(f.a), betaBefore = await children(f.b);
      await row(f.b).click(); await row(f.outside).waitFor();
      await upload('<DL><DT><H3>Wrapper &amp; &lt;kept&gt;</H3><DL><DT><A HREF="https://wrapper.test/?x=1&amp;y=2">Wrapped &amp; &lt;link&gt;</A></DL></DL>', 'wrapper.html');
      await poll(async () => (await children(f.b)).length === 2, 'wrapper imported');
      const folder = (await children(f.b)).find(n => n.title === 'Wrapper & <kept>'); assert(folder && !folder.url);
      const nested = await children(folder.id); assert.equal(nested.length, 1); assert.equal(nested[0].title, 'Wrapped & <link>'); assert.equal(nested[0].url, 'https://wrapper.test/?x=1&y=2');
      assert.deepEqual(nodeData(await children('2')), nodeData(rootBefore)); assert.deepEqual(await children(f.a), alphaBefore);
      assert.equal((await children(f.b))[0].id, betaBefore[0].id);
      await poll(async () => (await notices()).includes('Imported 2 items'), 'import total');
      return { destination: f.b, wrapper: folder.id, children: nested, notifications: await notices() };
    });
  await test('Nested current-folder export has scoped filename and escaped special characters',
    ['Real downloaded HTML uses current-folder filename', 'Recursive links/folders preserve decoded title and URL', 'Other root folder is excluded', 'Export writes no native bookmarks'], async f => {
      await row(f.a).click(); await row(f.direct).waitFor(); const before = await tree();
      const file = await exportDownload('nested-special-characters');
      assert.match(file.filename, /^bookmarks_alpha-beta-caf-_\d+_\d+_\d+\.html$/);
      const parsed = await page.evaluate(html => {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        return { folders: [...doc.querySelectorAll('H3')].map(e => e.textContent), links: [...doc.querySelectorAll('A')].map(e => ({ title: e.textContent, url: e.getAttribute('HREF') })), toolbar: doc.querySelector('H3').hasAttribute('PERSONAL_TOOLBAR_FOLDER') };
      }, file.html);
      assert.deepEqual(parsed.folders, ['Alpha & "<Beta>" / café', 'Nested & <Folder>']);
      assert.deepEqual(parsed.links, [{ title: 'A & "<direct>"', url: 'https://transfer.test/path?one=1&two=2' }, { title: 'Inner "<&>"', url: 'https://inside.test/?x=1&y=2' }]);
      assert.equal(parsed.toolbar, false); assert.deepEqual(await tree(), before);
      return { filename: file.filename, savedFile: file.path, parsed };
    });
  await test('Refused nested export read must not download partial HTML as successful',
    ['Nested getChildren refusal should fail the export rather than silently omit children'], async f => {
      await row(f.a).click(); await row(f.direct).waitFor(); const before = await tree();
      await page.evaluate(id => { window.__refuseExportFolder = id; }, f.nested);
      const downloads = []; page.on('download', download => downloads.push(download));
      await page.locator('#more-toggle').click(); await page.locator('#more-export').click();
      await poll(async () => downloads.length > 0 || (await notices()).includes('Export failed'), 'export completed or failed');
      await page.waitForTimeout(100);
      const files = [];
      for (const download of downloads) { const path = 'output/transfer-refused-read.html'; await download.saveAs(path); files.push({ filename: download.suggestedFilename(), html: await readFile(path, 'utf8'), path }); }
      const c = report.cases.at(-1); c.evidence = { readAttempts: await page.evaluate(() => window.__transferReadAttempts), notifications: await notices(), files, nativeTreeUnchanged: JSON.stringify(before) === JSON.stringify(await tree()) };
      assert(c.evidence.readAttempts.some(a => a.id === f.nested && a.refused));
      assert.deepEqual(await tree(), before);
      assert.equal(downloads.length, 0, 'Refused nested read still produced a download');
      assert((await notices()).includes('Export failed')); return c.evidence;
    }, true);
  await test('Selected item read refusal aborts export without silently skipping the item',
    ['Selected get(id) refusal shows Export failed', 'No download or false export success', 'Native bookmark tree is unchanged'], async f => {
      await row(f.a).click(); await row(f.direct).waitFor();
      for (const id of [f.direct, f.nested]) await row(id).click({ modifiers: ['Shift'] });
      assert.equal(await page.locator('.list-item.selected').count(), 2);
      await row(f.direct).click({ button: 'right' }); await page.locator('#context-menu.active').waitFor();
      const before = await tree(), downloads = [];
      page.on('download', download => downloads.push(download));
      await page.evaluate(id => {
        const get = chrome.bookmarks.get.bind(chrome.bookmarks); window.__selectedGetAttempts = [];
        chrome.bookmarks.get = async value => { window.__selectedGetAttempts.push(value); if (value === id) throw Error('Controlled selected export item read refusal'); return get(value); };
      }, f.direct);
      await page.locator('#context-export').click();
      await poll(async () => downloads.length || (await notices()).includes('Export failed'), 'selected read error feedback');
      await page.waitForTimeout(100); assert.equal(downloads.length, 0); assert.deepEqual(await tree(), before);
      const notifications = await notices(); assert(notifications.includes('Export failed')); assert(!notifications.some(n => n.includes('exported')));
      const calls = await page.evaluate(() => window.__selectedGetAttempts); assert(calls.includes(f.direct));
      return { refusedItem: f.direct, readAttempts: calls, notifications, downloads: 0 };
    });
  await test('Current folder title read refusal aborts export without substituting a root title',
    ['Current folder native get(id) refusal shows Export failed', 'No download, no false success, no native bookmark changes'], async f => {
      await row(f.a).click(); await row(f.direct).waitFor(); const before = await tree(), downloads = [];
      page.on('download', download => downloads.push(download));
      await page.evaluate(id => {
        const get = chrome.bookmarks.get.bind(chrome.bookmarks); window.__titleGetAttempts = [];
        chrome.bookmarks.get = async value => { window.__titleGetAttempts.push(value); if (value === id) throw Error('Controlled current folder title read refusal'); return get(value); };
      }, f.a);
      await page.locator('#more-toggle').click(); await page.locator('#more-export').click();
      await poll(async () => downloads.length || (await notices()).includes('Export failed'), 'title read error feedback');
      await page.waitForTimeout(100); assert.equal(downloads.length, 0); assert.deepEqual(await tree(), before);
      const notifications = await notices(); assert(notifications.includes('Export failed')); assert(!notifications.some(n => n.includes('exported')));
      return { refusedFolder: f.a, readAttempts: await page.evaluate(() => window.__titleGetAttempts), notifications, downloads: 0 };
    });
  // Keep the OS download last so a browser download failure cannot obscure refusal-handling evidence.
  scheduled.sort((a, b) => Number(a.name.includes('scoped filename')) - Number(b.name.includes('scoped filename')));
  for (const item of scheduled) await runTest(item);
} finally { report.finished = new Date().toISOString(); await save('docs/evidence/transfer-edges.json', report); await page?.close(); await run.context.close(); }
if (report.cases.some(c => c.status !== 'pass') || report.errors.length) process.exitCode = 1;
