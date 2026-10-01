import { hideContextMenu } from './interactions';
import { showThemePicker } from './storage';

export function initMoreMenu() {
  const bar = document.getElementById('more-bar');
  const toggle = document.getElementById('more-toggle');
  const actions = document.getElementById('more-actions');
  if (!bar || !toggle || !actions) return;

  const close = (restoreFocus = false) => {
    if (!bar.hasAttribute('data-open')) return;
    bar.removeAttribute('data-open');
    actions.inert = true;
    toggle.inert = false;
    toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) toggle.focus({ preventScroll: true });
  }

  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    hideContextMenu();
    bar.setAttribute('data-open', '');
    toggle.inert = true;
    actions.inert = false;
    toggle.setAttribute('aria-expanded', 'true');
    if (event.detail === 0) actions.querySelector<HTMLButtonElement>('.more-button:not(:disabled)')?.focus({ preventScroll: true });
  });

  document.getElementById('more-customize')?.addEventListener('click', (event) => {
    event.stopPropagation();
    close();
    showThemePicker(event.detail === 0);
  });

  document.getElementById('more-import')?.addEventListener('click', (event) => {
    event.stopPropagation();
    close();
    document.getElementById('import-file-input')?.click();
  });

  document.getElementById('more-export')?.addEventListener('click', (event) => {
    event.stopPropagation();
    close();
    document.dispatchEvent(new CustomEvent('exportBookmarks'));
  });

  document.getElementById('more-feedback')?.addEventListener('click', (event) => {
    event.stopPropagation();
    close();
  });

  document.addEventListener('click', (event) => {
    if (bar.hasAttribute('data-open') && !(event.target instanceof Node && actions.contains(event.target))) close();
  });

  document.addEventListener('contextmenu', () => close());

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !bar.hasAttribute('data-open')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close(true);
  }, true);
}
