import { folderIconOptions, getFolderIconSearchTerms } from './utils';

const tokenize = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
let searchWords: Map<string, string[]> | undefined;
let indexedNames: string[] | undefined;

export function searchFolderIcons(query: string) {
  const words = tokenize(query);
  if (words.length === 0) return [...folderIconOptions];
  // Build the picker index only when the user searches for an icon.
  if (!searchWords || indexedNames !== folderIconOptions) {
    indexedNames = folderIconOptions;
    searchWords = new Map(folderIconOptions.map(name => [
      name, tokenize([name, ...(getFolderIconSearchTerms()[name] || [])].join(' '))
    ]));
  }
  return folderIconOptions.filter(name =>
    words.every(word => searchWords!.get(name)!.some(term => term.startsWith(word)))
  );
}

export function getIconOptionScrollDelta(
  optionRect: Pick<DOMRect, "top" | "bottom">,
  viewportRect: Pick<DOMRect, "top" | "bottom">,
  bottomInset = 8,
  topInset = 48
) {
  const bottomBoundary = viewportRect.bottom - bottomInset;
  if (optionRect.bottom > bottomBoundary) {
    return optionRect.bottom - bottomBoundary;
  }
  const topBoundary = viewportRect.top + topInset;
  if (optionRect.top < topBoundary) {
    return optionRect.top - topBoundary;
  }
  return 0;
}
