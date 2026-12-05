import { hideContextMenu } from './interactions';
import { showThemePicker } from './storage';
import { focusMoreButton, resetKeyboardFocus } from './keyboard';
import { onRaindropButton, isRaindropConnected } from './raindrop';
import { showRaindropMenu } from './interactions';

export function initMoreMenu() {
  const bar = document.getElementById('more-bar');
  const toggle = document.getElementById('more-toggle');
  const actions = document.getElementById('more-actions');
  if (!bar || !toggle || !actions) return;

  const raindropButton = document.getElementById('more-raindrop');
  const raindropMenu = document.getElementById('raindrop-menu');
  const raindropMenuOpen = () => Boolean(raindropMenu?.classList.contains('active'));

  const close = (restoreFocus = false) => {
    if (!bar.hasAttribute('data-open')) return;
    // The Raindrop menu belongs to its button in this bar; it closes with the bar.
    if (raindropMenuOpen()) hideContextMenu();
    bar.removeAttribute('data-open');
    actions.inert = true;
    toggle.inert = false;
    toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) focusMoreButton();
    else resetKeyboardFocus();
  }

  const visibleActions = () => Array.from(actions.querySelectorAll<HTMLElement>('.more-button'))
    .filter(action => !action.hasAttribute('disabled') && action.getClientRects().length > 0);

  toggle.addEventListener('focus', () => {
    if (!toggle.classList.contains('keyboard-focused')) focusMoreButton();
  });

  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    hideContextMenu();
    bar.setAttribute('data-open', '');
    toggle.inert = true;
    actions.inert = false;
    toggle.setAttribute('aria-expanded', 'true');
    if (event.detail === 0) visibleActions()[0]?.focus({ preventScroll: true });
  });

  document.getElementById('more-customize')?.addEventListener('click', (event) => {
    event.stopPropagation();
    close(event.detail === 0);
    showThemePicker(event.detail === 0);
  });

  document.getElementById('more-import')?.addEventListener('click', (event) => {
    event.stopPropagation();
    close(event.detail === 0);
    document.getElementById('import-file-input')?.click();
  });

  document.getElementById('more-export')?.addEventListener('click', (event) => {
    event.stopPropagation();
    close(event.detail === 0);
    document.dispatchEvent(new CustomEvent('exportBookmarks'));
  });

  // Raindrop: connects, or opens the small menu with Sync now and Disconnect.
  // When connected, this bar stays open and the menu opens above the Raindrop
  // button itself. A second click on the button closes the menu again.
  raindropButton?.addEventListener('click', (event) => {
    event.stopPropagation();
    const fromKeyboard = event.detail === 0;
    if (raindropMenuOpen()) { hideContextMenu(); return; }
    if (!isRaindropConnected()) close(false);
    void onRaindropButton(raindropButton, fromKeyboard, showRaindropMenu);
  });

  document.getElementById('more-feedback')?.addEventListener('click', (event) => {
    event.stopPropagation();
    close(event.detail === 0);
  });

  document.addEventListener('click', (event) => {
    if (bar.hasAttribute('data-open') && !(event.target instanceof Node && actions.contains(event.target))) close();
  });

  document.addEventListener('contextmenu', () => close());

  bar.addEventListener('focusout', (event) => {
    const next = event.relatedTarget;
    // Moving into the Raindrop menu keeps the bar open under it.
    if (next instanceof Node && !bar.contains(next) && !raindropMenu?.contains(next)) close();
  });

  document.addEventListener('keydown', (event) => {
    if (!bar.hasAttribute('data-open')) return;
    if (raindropMenuOpen()) {
      // The Raindrop menu handles its own arrows and Enter. Escape closes only
      // that menu and returns to its button in the bar.
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        hideContextMenu();
        raindropButton?.focus({ preventScroll: true });
      }
      return;
    }
    // The open menu owns keyboard input; arrows must not move bookmarks behind it.
    event.stopImmediatePropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
      return;
    }
    const items = visibleActions();
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    let nextIndex: number;
    if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = items.length - 1;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      nextIndex = index < 0 ? 0 : (index + 1) % items.length;
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      nextIndex = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      (items[index] ?? items[0]).click();
      return;
    } else return;
    event.preventDefault();
    items[nextIndex].focus({ preventScroll: true });
  }, true);
}
