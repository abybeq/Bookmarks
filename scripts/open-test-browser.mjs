// Opens Helium with the current build in a separate test profile, for trying
// things by hand. Personal bookmarks are not touched: the profile lives in
// output/manual-profile and is kept between runs. Close the window to finish.
// Run: npx wxt build, then node scripts/open-test-browser.mjs
// Fresh start: node scripts/open-test-browser.mjs --fresh
import { rm } from 'node:fs/promises';
import { launch } from './helium.mjs';

const profile = 'output/manual-profile';
if (process.argv.includes('--fresh')) await rm(profile, { recursive: true, force: true });
const { context, ids } = await launch(profile, ['.output/chrome-mv3']);
const page = context.pages()[0] ?? await context.newPage();
await page.goto(`chrome-extension://${ids['better bookmarks v3 (local)']}/newtab.html`);
console.log('Helium is open. Close its window to finish.');
await new Promise(resolve => context.on('close', resolve));
