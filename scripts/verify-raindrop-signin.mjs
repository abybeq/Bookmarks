// Checks the real Raindrop sign-in in Helium: More → Raindrop opens Raindrop's
// sign-in window through the sign-in server. A person signs in to the TEST
// account there (the script never types a password). Then the script waits for
// the first sync and records what happened.
// Run (with a window, a person is needed): node scripts/verify-raindrop-signin.mjs
import { rm } from 'node:fs/promises';
import { launch, save } from './helium.mjs';

const profile = 'output/raindrop/signin-profile';
await rm(profile, { recursive: true, force: true });
const { context, ids } = await launch(profile, ['.output/chrome-mv3']);
const page = await context.newPage();
await page.goto(`chrome-extension://${ids['better bookmarks v3 (local)']}/newtab.html`);
await page.waitForSelector('#more-toggle');

const status = () => page.evaluate(async () => (await chrome.storage.local.get('raindropStatus')).raindropStatus ?? null);
const result = { startedAt: new Date().toISOString() };
try {
  await page.click('#more-toggle');
  await page.click('#more-raindrop');
  console.log('Sign-in window should be open. Waiting up to 5 minutes for the sign-in…');
  const deadline = Date.now() + 5 * 60_000;
  let current = await status();
  while (Date.now() < deadline && !(current?.connected && (current.phase === 'idle' || current.phase === 'error'))) {
    await page.waitForTimeout(1000);
    current = await status();
  }
  result.status = current;
  result.tokens = await page.evaluate(async () => {
    const auth = (await chrome.storage.local.get('raindropAuth')).raindropAuth;
    // Only whether each part exists; token values never leave the browser.
    return auth ? { access: Boolean(auth.accessToken), refresh: Boolean(auth.refreshToken), expiresAt: auth.expiresAt ?? null } : null;
  });
  result.folders = await page.evaluate(async () => (await chrome.bookmarks.getChildren('2')).map(node => node.title));
  await page.reload();
  await page.waitForSelector('.breadcrumb-sync-status', { timeout: 10000 }).catch(() => {});
  await page.screenshot({ path: 'output/raindrop/signin-root.png' });
  result.ok = Boolean(current?.connected && current.phase === 'idle' && result.tokens?.access);
} finally {
  await save('output/raindrop/signin-report.json', result);
  console.log(JSON.stringify(result, null, 2));
  await context.close();
}
