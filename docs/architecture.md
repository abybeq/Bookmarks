# Architecture decisions

## UI choice, 2026-09-30

WXT 0.21.4 + TypeScript 6.0.3 (strict) + Svelte 5.57.1, compatible with the installed Node 22.22.3. Svelte-check supports TypeScript 5/6; TypeScript 7 was therefore not selected. Exact dependencies and transitive versions are locked in package-lock.json.

Before the full port, two finished production entrypoints read actual Chrome bookmarks, display folders and links with the same CSS, navigate and update a saved row. In an isolated Helium 154.0.8037.57 profile, 20 alternating repetitions on 1,000 synthetic bookmarks produced startup medians DOM 40.3 ms and Svelte 41.0 ms (p95 43.6/45.6 ms). Folder navigation 30.3/30.4 ms, saved row update 33.3/33.3 ms. These intervals include two animation frames to observe committed layout. Most root rows number 50; this narrow result does not establish performance on arbitrary large flat lists. First measurements included outliers (186.8 ms DOM navigation, 274.8 ms Svelte startup). No substantial consistent DOM advantage was demonstrated; retain the planned Svelte approach. Scripts and raw results: scripts/compare.mjs and output/compare.json.

Svelte owns keyed list sections. The `listRows.ts` action owns folder-list rows, keyed by bookmark ID; search owns its rows by search key in `search.ts`, following the measured decisions below. Native controllers retain the existing transport, focus, selection and drag geometry; both renderers keep the source DOM classes and data attributes. Native browser bookmarks remain authoritative. Services are separate from components. A minimal MV3 service worker opens the page from action/context-menu events; it owns no interactive state.

## Original behavior

The read-only snapshot is reference/current-v2.zip (SHA-256 61e178cc19c85e4b83321b8372b2550898df45081ca31d0054d6c5261f576d17). The source inventory and parity checklist define concrete retained behavior. Known partial-failure defects are corrected when carrying their behavior forward would lose or duplicate user data.

## Sources

- WXT frontend modules: https://wxt.dev/guide/essentials/frontend-frameworks.html
- Svelte component/API documentation: https://svelte.dev/docs/svelte/overview

## Data and writes

`chrome.bookmarks` owns saved bookmarks. One coalesced tree read builds child, descendant-count and search indexes. Native bookmark events invalidate that snapshot. Rendering and navigation carry version tokens and captured folder IDs so a late response cannot replace a newer folder or save into a destination selected after an operation started.

Undo retains up to 20 recent actions for 10 seconds, matching the existing interaction. It exposes only completed native writes. A partly completed group records the successful subset. Moves record the real position immediately before each write and restore inverse operations in reverse sequence, including Chrome's forward-index adjustment. Deleted folders restore their subtree and remap custom-icon IDs; a retry reuses children already restored. Undo of grouping moves children out before removing an empty folder, avoiding recursive deletion of unrelated data.

`theme` and `folderIcons` keep the v2 keys and semantics. Validation is idempotent and does not overwrite unknown/damaged source data merely on load. A Web Lock and local queue protect settings read/merge/write across manager tabs. Storage events update visible themes/icons. A separately loaded Dev extension has a separate origin; compatibility does not grant access to another extension ID's storage.

Favicon IndexedDB keeps `faviconCache`, version 2, `favicons`, domain keys and seven-day expiry. A pending read waits for the existing DB open, and network work is deduplicated per domain. Blocked/unavailable IndexedDB falls back without blocking the list. Requests contain the hostname and use no referrer. Fonts and all folder-picker SVGs are local; no additional host permission is introduced.

## UI and controller ownership

Svelte owns keyed folder sections. Within each folder section, `listRows.ts` batches new row HTML into one fragment and retains existing nodes by ID, updating only changed content and order. Search reconciles rows through a persistent key-to-node Map and updates query highlights independently. Native controllers own selected/focused classes, input drafts and the drag transport; neither renderer replaces those states on ordinary updates. Search detaches and restores the complete folder fragment, including section anchors. Native drag temporarily reparents selected rows for landing expansion and restores their original positions before reconciliation. Mouse transport remains real HTML drag-and-drop.

List records are immutable snapshots replaced as arrays. `model.svelte.ts` uses `$state.raw` for those arrays: an initial full-app measurement identified an unnecessary cost from thousands of deeply proxied records, despite the small DOM/Svelte pilot being comparable. Subsequent full-app measurements justified native row reconciliation. Search remains immediate per keystroke. No virtualization, Web Worker or debounce was introduced.

The existing CSS, font, icons and English UI text are preserved. The full 1,402-icon picker index is fetched on opening the picker; startup uses 23 common icons and a name registry. Before revealing a folder, required uncommon saved icons load their individual bundled SVGs, validate their geometry and render as inline paths. This prevents a blank first-frame mask without fetching the full catalog. Old icons remain visible during storage changes; obsolete loads cannot overwrite a newer choice. `scripts/generate-icons.mjs` regenerates the assets from the pinned snapshot.

Inline save failures restore the draft, target and origin folder for retry, unless navigation or a newer draft superseded the operation. Controllers invalidate obsolete picker loads and box-selection reads on cancellation. Gesture timing remains defined by the original interaction: 300 ms folder/reorder dwell, 100 ms breadcrumb targeting, 200 ms landing and 220 ms grouped expansion; runtime evidence is documented separately from these source constants.

## Further measured list work

The full 10,000-bookmark dataset exposed a repeatable folder-navigation cost not visible in the small pilot (about 176 ms versus 143 ms for v2). Removing separate row component roots alone did not change that result. A native keyed-row action reduced the three-run probe to 141 ms versus 147 ms for v2, so the final folder renderer uses that action rather than individual Svelte rows. Search still had a 6.8% median regression at 1,000 bookmarks (401/375 ms for the complete 12-character query). Skipping unchanged array reconciliation did not remove it; indexing a live HTMLCollection during highlight writes made it worse and was discarded. Replacing search row components with the existing native keyed strategy produced a six-run probe of 385/386 ms. Final twelve-run results are in `performance.md`; previous results and probes remain in `evidence/`. The final renderer is checked against native drag, selection, focus/draft identity and pixel comparisons. No virtualization or second application framework was added.

## Rendering cost of long lists, 2026-12

Profiling 10,000 search results showed that most of each keystroke went to browser layout, paint and compositor commit for rows outside the viewport, not to JavaScript. Rows now use `content-visibility: auto` with a 40px intrinsic block size; rows have a fixed height, so scroll height and row geometry are unchanged. The hover and focus pill variables are registered non-inherited custom properties, so pointer movement no longer restyles every row. Repeated icon and row-skeleton markup is parsed once and cloned (`src/modules/markup.ts`). This keeps the full DOM list: no virtualization was added, and a single 10,000-row folder still scrolls at about 20 frames per second. Results and limits: `performance.md`.
