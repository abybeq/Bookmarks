import { cp, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const source = new URL('../.output/chrome-mv3/', import.meta.url);
const destination = new URL('../releases/helium-v3/', import.meta.url);
let installed;
try {
  installed = JSON.parse(await readFile(new URL('manifest.json', destination), 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  console.log('Helium sync skipped: no local v3 installation folder.');
  process.exit(0);
}
const built = JSON.parse(await readFile(new URL('manifest.json', source), 'utf8'));
if (installed.name !== 'better bookmarks v3 (local)' || built.name !== installed.name) {
  throw new Error('Helium sync requires the existing local v3 installation.');
}
for (const key of ['permissions', 'host_permissions']) {
  if (JSON.stringify((built[key] ?? []).toSorted()) !== JSON.stringify((installed[key] ?? []).toSorted())) {
    throw new Error(`Helium sync stopped: ${key} changed; review installation permissions first.`);
  }
}
// Keep the installation path and extension ID stable; browser data lives in the profile.
await cp(source, destination, { recursive: true, force: true });
console.log(`Helium v3 files updated: ${fileURLToPath(destination)}. Reload the extension and its open tabs.`);
