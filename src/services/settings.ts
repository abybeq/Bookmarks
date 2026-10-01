// Keep the v2 keys and validate values without overwriting damaged or unknown source data.
import { DEFAULT_THEME } from '../modules/state';
import { DEFAULT_FOLDER_ICON, isKnownFolderIcon } from '../modules/utils';
export const THEMES = ['frost','default','blue','lavender','slate','mint','sage','sand','amber','terra','mocha','rose','blush','orchid','violet'];
export function validateTheme(value: unknown): string {
  return typeof value === 'string' && THEMES.includes(value) ? value : DEFAULT_THEME;
}
export function validateFolderIcons(value: unknown): Record<string,string> {
  const result: Record<string,string> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [id, icon] of Object.entries(value)) {
    if (/^\d+$/.test(id) && typeof icon === 'string' && isKnownFolderIcon(icon) && icon !== DEFAULT_FOLDER_ICON) result[id] = icon;
  }
  return result;
}
let settingsQueue: Promise<unknown> = Promise.resolve();
// Web Locks coordinates read/merge/write across extension pages; serial queue covers older browsers.
export function withSettingsLock<T>(operation: () => Promise<T>): Promise<T> {
  const execute = () => typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request('better-bookmarks-settings', operation) : operation();
  const result = settingsQueue.then(execute, execute);
  settingsQueue = result.catch(() => {});
  return result;
}
