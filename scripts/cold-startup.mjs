import {launch, seed, save, summary} from './helium.mjs';
import {readFile, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {performance as hostClock} from 'node:perf_hooks';

const repetitions = 5;
const runId = Date.now();
const variants = [
  {name: 'legacy', extension: 'reference/legacy', manifestName: 'better bookmarks'},
  {name: 'v3', extension: '.output/chrome-mv3', manifestName: 'better bookmarks v3 (local)'}
];
const output = 'output/cold-startup.json';
const report = {
  started: new Date().toISOString(), repetitions, browser: null,
  device: {
    platform: process.platform, arch: process.arch,
    cpu: execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string'], {encoding: 'utf8'}).trim(),
    memoryBytes: Number(execFileSync('sysctl', ['-n', 'hw.memsize'], {encoding: 'utf8'}).trim())
  },
  method: 'Headed Helium, production extension pages. Each variant has its own synthetic profile per dataset. Seed through the native bookmarks API in an untimed setup process, close every setup page, then close that process. Every paired sample restarts Helium with only the selected extension enabled and navigates a new page to its direct extension URL. Reject samples if the measured extension already has an automatically opened page in that process. Close measured pages before their browser context so they cannot be restored on the next restart. Alternate variant order between pairs. Page visible/ready times use performance.now() relative to the page performance.timeOrigin, and include two animation frames after the full root row count. Ready also requires the same three document keydown registrations as performance.mjs. Browser launch/service-worker IPC, new-page IPC and navigation-call IPC are recorded separately and are not added to page-ready time. Favicon requests return 404.',
  limitations: [
    'This is a process restart measurement. OS caches are not cleared; it is not cold hardware or cold disk startup.',
    'Profile, disk cache and extension settings persist across the five samples after setup. The first sample is separately identifiable.',
    'Automatic pages are listed. An automatic chrome-extension page belonging to the measured extension invalidates the sample before navigation; about:blank is allowed.',
    'Five samples give only a coarse p95; do not treat it as a stable tail-latency estimate.',
    'Browser launchAndWorkerIpcMs includes Playwright/extension-worker discovery and can include launcher waiting. It is not a pure browser launch metric.'
  ],
  buildJsSha256: {}, referenceArchiveSha256: '', datasets: [], errors: []
};

async function buildHashes() {
  return Object.fromEntries(await Promise.all(
    (await readdir('.output/chrome-mv3/chunks')).filter(name => name.endsWith('.js')).sort().map(async name => [
      name, createHash('sha256').update(await readFile(`.output/chrome-mv3/chunks/${name}`)).digest('hex')
    ])
  ));
}

function recordError(stage, count, shape, variant, error, pair = null) {
  const entry = {stage, count, shape, variant, pair, message: String(error)};
  report.errors.push(entry);
  console.error('ERROR', JSON.stringify(entry));
}

async function prepareProfile(count, shape, variant) {
  const profile = `output/helium-cold-${runId}-${count}-${shape}-${variant.name}`;
  const run = await launch(profile, [variant.extension]);
  try {
    report.browser ??= run.version;
    await run.context.route('https://a.favicon.im/**', route => route.fulfill({status: 404, body: ''}));
    const id = run.ids[variant.manifestName];
    const worker = run.context.serviceWorkers().find(candidate => new URL(candidate.url()).hostname === id);
    if (!worker) throw new Error(`Setup worker unavailable for ${variant.name}`);
    await worker.evaluate(() => chrome.storage.local.clear());
    await seed(worker, count, shape);
    const fixture = await worker.evaluate(async () => {
      const canonical = node => ({title: node.title, url: node.url ?? null, children: (node.children ?? []).map(canonical)});
      const tree = (await chrome.bookmarks.getTree())[0];
      const root = tree.children.find(node => node.id === '2');
      return {rootRows: root.children.length, tree: canonical(root)};
    });
    return {
      profile: run.profile, extensionId: id, rootRows: fixture.rootRows,
      fixtureSha256: createHash('sha256').update(JSON.stringify(fixture.tree)).digest('hex')
    };
  } finally {
    try {
      for (const page of run.context.pages()) await page.close();
    } finally {
      await run.context.close();
    }
  }
}

async function measure(dataset, variant, pair) {
  const state = dataset.versions[variant.name];
  const sample = {pair, variant: variant.name, firstAfterSetup: pair === 0, status: 'pending'};
  state.raws.push(sample);
  let run;
  let page;
  try {
    const launchStart = hostClock.now();
    run = await launch(state.profile, [variant.extension]);
    sample.launchAndWorkerIpcMs = hostClock.now() - launchStart;
    if (run.ids[variant.manifestName] !== state.extensionId) throw new Error('Extension ID changed after process restart');
    await run.context.route('https://a.favicon.im/**', route => route.fulfill({status: 404, body: ''}));
    const automaticPages = run.context.pages();
    sample.automaticPageUrls = automaticPages.map(page => page.url());
    if (sample.automaticPageUrls.some(url => url.startsWith(`chrome-extension://${state.extensionId}/`))) {
      sample.processColdEligible = false;
      sample.invalidReason = 'Measured extension already opened automatically before timed navigation; its startup JavaScript may be warm in this process';
      throw new Error(sample.invalidReason);
    }
    sample.processColdEligible = true;
    const pageStart = hostClock.now();
    page = await run.context.newPage();
    sample.newPageIpcMs = hostClock.now() - pageStart;
    for (const automatic of automaticPages) await automatic.close();
    page.on('pageerror', error => recordError('page', dataset.count, dataset.shape, variant.name, error, pair));
    await page.addInitScript(expected => {
      window.__ready = 0;
      window.__visible = 0;
      window.__keyboardListeners = 0;
      const observe = () => {
        const complete = document.querySelectorAll('#items-grid .list-item[data-item-id]').length === expected;
        if (complete && !window.__visible) {
          window.__visible = -1;
          requestAnimationFrame(() => requestAnimationFrame(() => { window.__visible = performance.now(); }));
        }
        if (complete && window.__keyboardListeners >= 3 && !window.__ready) {
          window.__ready = -1;
          requestAnimationFrame(() => requestAnimationFrame(() => { window.__ready = performance.now(); }));
        }
      };
      const original = Document.prototype.addEventListener;
      Document.prototype.addEventListener = function(type, ...args) {
        if (type === 'keydown') { window.__keyboardListeners++; observe(); }
        return original.call(this, type, ...args);
      };
      new MutationObserver(observe).observe(document, {subtree: true, childList: true});
    }, state.rootRows);
    const navigateStart = hostClock.now();
    await page.goto(`chrome-extension://${state.extensionId}/newtab.html`);
    sample.navigationCallIpcMs = hostClock.now() - navigateStart;
    await page.waitForFunction(() => window.__ready > 0 && window.__visible > 0, {}, {timeout: 30000});
    Object.assign(sample, await page.evaluate(() => ({
      pageTimeOriginEpochMs: performance.timeOrigin,
      visibleMs: window.__visible, readyMs: window.__ready,
      readyEpochMs: performance.timeOrigin + window.__ready,
      keyboardListeners: window.__keyboardListeners,
      renderedRootRows: document.querySelectorAll('#items-grid .list-item[data-item-id]').length
    })));
    sample.status = 'pass';
    console.log('sample', dataset.count, dataset.shape, variant.name, pair, JSON.stringify(sample));
  } catch (error) {
    sample.status = 'fail';
    sample.error = String(error);
    recordError(sample.processColdEligible === false ? 'invalid-process-cold' : 'sample', dataset.count, dataset.shape, variant.name, error, pair);
  } finally {
    if (page && !page.isClosed()) {
      try {
        await page.close();
      } catch (error) {
        recordError('page-close', dataset.count, dataset.shape, variant.name, error, pair);
      }
    }
    if (run) await run.context.close();
    await save(output, report);
  }
}

try {
  report.buildJsSha256 = await buildHashes();
  report.referenceArchiveSha256 = createHash('sha256').update(await readFile('reference/current-v2.zip')).digest('hex');
  for (const [count, shape] of [[50, 'flat'], [1000, 'flat'], [10000, 'large-flat']]) {
    const dataset = {count, shape, versions: {}};
    report.datasets.push(dataset);
    for (const variant of variants) {
      try {
        dataset.versions[variant.name] = {...await prepareProfile(count, shape, variant), raws: []};
      } catch (error) {
        recordError('setup', count, shape, variant.name, error);
        throw error;
      }
    }
    if (dataset.versions.legacy.fixtureSha256 !== dataset.versions.v3.fixtureSha256) throw new Error('Variants have different synthetic fixture content');
    for (let pair = 0; pair < repetitions; pair++) {
      for (const variant of pair % 2 ? [...variants].reverse() : variants) await measure(dataset, variant, pair);
    }
    for (const state of Object.values(dataset.versions)) {
      const passed = state.raws.filter(sample => sample.status === 'pass');
      state.summary = Object.fromEntries(['visibleMs', 'readyMs', 'launchAndWorkerIpcMs', 'newPageIpcMs', 'navigationCallIpcMs'].map(field => [field, summary(passed.map(sample => sample[field]))]));
    }
    await save(output, report);
  }
} catch (error) {
  report.errors.push({stage: 'run', message: String(error)});
} finally {
  report.buildJsSha256After = await buildHashes();
  report.buildUnchanged = JSON.stringify(report.buildJsSha256) === JSON.stringify(report.buildJsSha256After);
  if (!report.buildUnchanged) report.errors.push({stage: 'run', message: 'Production JavaScript changed during measurements'});
  report.finished = new Date().toISOString();
  await save(output, report);
}
if (report.errors.length) process.exitCode = 1;
