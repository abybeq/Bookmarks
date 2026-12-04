// Speed helper. Thousands of rows show the same few icons and the same row
// skeleton. Parsing a piece of HTML once and copying the parsed nodes is several
// times faster than having the browser parse the same text again for each row.
// Only trusted markup built by this extension goes in here: callers escape
// bookmark data before it becomes part of a string.
const MAX_REMEMBERED = 256; // favicons differ per site; start over past this
const parsed = new Map<string, HTMLTemplateElement>();

export function cloneMarkup(html: string): DocumentFragment {
  let template = parsed.get(html);
  if (!template) {
    if (parsed.size >= MAX_REMEMBERED) parsed.clear();
    template = document.createElement('template');
    template.innerHTML = html;
    parsed.set(html, template);
  }
  return template.content.cloneNode(true) as DocumentFragment;
}
