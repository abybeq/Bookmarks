import type { ListSection } from './model';

// Controllers replace complete arrays; nested rows are immutable render records.
// Raw signals keep keyed Svelte updates without thousands of deep object proxies.
class ListModel {
  sections = $state.raw<ListSection[]>([]);
  empty = $state(false);
}
export function createListModel() { return new ListModel(); }
