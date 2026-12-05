import type { Action } from 'svelte/action';
import type { ListRow } from './model';
import { escapeHtml } from '../modules/utils';
import { cloneMarkup } from '../modules/markup';

interface MountedRow {
  node: HTMLElement;
  previous: Readonly<ListRow>;
  icon: HTMLElement | null;
  title: HTMLElement | null;
  meta: HTMLElement | null;
}

function markup(row: ListRow): string {
  // Inline and icon HTML come from the existing trusted local render services.
  // All bookmark data, including attributes, is escaped at this boundary.
  if (row.type === 'inline') return (row.html ?? '').trim();
  const tag = row.type === 'link' ? 'a' : 'div';
  const href = row.type === 'link' && row.url !== undefined ? ` href="${escapeHtml(row.url)}"` : '';
  const metaClass = row.type === 'folder' ? 'list-item-meta' : 'list-item-url';
  // A pinned row keeps the draggable class (it is still a drop target) but cannot be picked up.
  const drag = row.pinned ? 'draggable="false" data-pinned=""' : 'draggable="true"';
  return `<${tag} class="list-item draggable" ${drag}${href} data-item-id="${escapeHtml(row.id)}" data-type="${row.type}"><div class="list-item-icon">${row.icon}</div><span class="list-item-title">${escapeHtml(row.title)}</span><span class="${metaClass}">${escapeHtml(row.meta)}</span></${tag}>`;
}

function updateRow(mounted: MountedRow, row: ListRow): void {
  const previous = mounted.previous;
  if (row.type === 'inline') return;
  if (row.title !== previous.title) mounted.title!.textContent = row.title;
  if (row.meta !== previous.meta) mounted.meta!.textContent = row.meta;
  // Copies a parsed icon instead of parsing the same markup for every row
  // (after a move, all 10,000 rows of a large folder can get new icon markup).
  if (row.icon !== previous.icon) mounted.icon!.replaceChildren(cloneMarkup(row.icon));
  if (row.type === 'link' && row.url !== previous.url) {
    if (row.url === undefined) mounted.node.removeAttribute('href');
    else mounted.node.setAttribute('href', row.url);
  }
  if (Boolean(row.pinned) !== Boolean(previous.pinned)) {
    mounted.node.toggleAttribute('data-pinned', Boolean(row.pinned));
    mounted.node.setAttribute('draggable', row.pinned ? 'false' : 'true');
  }
  if (row.title !== previous.title || row.meta !== previous.meta || row.icon !== previous.icon || row.url !== previous.url || Boolean(row.pinned) !== Boolean(previous.pinned)) {
    mounted.previous = { ...row };
  }
}

// Svelte owns the keyed sections; this action owns every row inside a section.
// One HTML parse creates new rows together, while retained rows keep native
// selection/focus classes, loaded favicons, and inline input nodes/handlers.
export const listRows: Action<HTMLElement, ListRow[]> = (section, initialRows) => {
  const mounted = new Map<string, MountedRow>();
  const template = document.createElement('template');

  function reconcile(rows: ListRow[]): void {
    const ids = new Set<string>();
    const added: ListRow[] = [];
    for (const row of rows) {
      ids.add(row.id);
      let current = mounted.get(row.id);
      if (current && (current.previous.type !== row.type || (row.type === 'inline' && current.previous.html !== row.html))) {
        current.node.remove();
        mounted.delete(row.id);
        current = undefined;
      }
      if (current) updateRow(current, row);
      else added.push(row);
    }
    for (const [id, current] of mounted) {
      if (!ids.has(id)) {
        current.node.remove();
        mounted.delete(id);
      }
    }

    if (added.length) {
      template.innerHTML = added.map(markup).join('');
      const nodes = Array.from(template.content.children) as HTMLElement[];
      if (nodes.length !== added.length) throw new Error('List row markup must contain exactly one root element');
      for (let index = 0; index < added.length; index++) {
        const row = added[index];
        const node = nodes[index];
        mounted.set(row.id, {
          node, previous: { ...row },
          icon: row.type === 'inline' ? null : node.children[0] as HTMLElement,
          title: row.type === 'inline' ? null : node.children[1] as HTMLElement,
          meta: row.type === 'inline' ? null : node.children[2] as HTMLElement
        });
      }
      // Insert the parsed batch once. The cursor below only moves rows whose
      // order differs, and leaves an entirely new batch in its parsed order.
      section.append(template.content);
    }

    let cursor = section.firstChild;
    for (const row of rows) {
      const node = mounted.get(row.id)!.node;
      if (node !== cursor) section.insertBefore(node, cursor);
      cursor = node.nextSibling;
    }
  }

  reconcile(initialRows);
  return {
    update: reconcile,
    destroy() {
      for (const current of mounted.values()) current.node.remove();
      mounted.clear();
    }
  };
};
