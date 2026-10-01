# Независимые проверки Helium

Дата: 2026-10-01T02:57:51.551Z. Helium: 154.0.8037.57. Профиль: `output/helium-additional-core-final-profile`.

Production-сборка, реальные browser API на синтетических данных и trusted Playwright/CDP mouse/keyboard input. Ни один drag не использует dispatchEvent. HTTPS назначения и favicon запросы перехвачены локальными тестовыми ответами.

| Проверка | Checklist | Результат |
| --- | --- | --- |
| Root scope, sections, count and empty nested folder | N02, N03, N05 | pass |
| Create bookmark through blank-space menu and Undo | C01, C02, U01 | pass |
| Create folder cancel/commit and inline rename Undo | C03, C05, U01 | pass |
| Bookmark edit Name focus, Tab cycle, Escape and Undo | C04, C06, K14, U01 | pass |
| Delete link and populated folder confirmation with Undo | C10, C11, C13, U02 | pass |
| Shift selection, range contraction, keyboard reorder and Undo | M01, M02, K07, K08, U04 | pass |
| Selected links create folder, inline rename and single Undo | M11, U04 | pass |
| More reverses, closes outside/Escape, search hides import/export | A01, A02, A03, S17 | pass |
| Theme hover rollback, keyboard commit and light/dark screenshots | A04, A05, A06, V01 | pass |
| Folder icon search, hover rollback, commit and reload | A08, A09, A10, A12 | pass |
| External bookmark change updates current list and search | P02, S18 | pass |
| History pagination and explicit history deletion | S07, S08, S16 | pass |
| Reduced motion reverses More without transition | V06, A02 | pass |
| Native blank-space box selection | M04, M05 | pass |
| Search cancellation reuses exact row objects across re-entry | S09, P10 | pass |
| External title update preserves row, selection and keyboard focus | P02, P10 | pass |
| External update preserves inline draft node, focus and text selection | C06, P02 | pass |
| Injected bookmark create/update refusal retains draft and supports one retry | C02, C04, C06 | pass |
| Search keeps row identity through ranking, membership, highlights and folder metadata/icons | S18, P02, P10, A12 | pass |
| Back resolves moved folder ancestry and normalizes a deleted history target | N07, N09, P02 | pass |
| Saved custom cat icon has inline SVG on first visible frame without catalog preload | A12, P01 | pass |
| Offline favicon shows SVG and recovery updates the same existing domain row | P03, P04, P02 | pass |
| Folder navigation, Back/Forward, deep hash and missing-folder recovery | N06, N07, N09 | pass |
| Malformed HTML import preserves existing bookmarks and reports failure | I01, I03 | pass |
| Theme and custom folder icon survive full profile restart | A06, A12 | pass |
| Open all creates group of direct links only | M13, M15 | pass |

Подробные результаты: `output/browser-agent/results.json`, снимки и скачанные HTML в той же папке.

## Непроверенное

- Toolbar action and browser page context menu require native browser-chrome controls; not covered by page automation.
- Measured comparisons, failure injection, all 15 theme colors, self/descendant drag and OS cancellation need separate evidence.
- Browser input is trusted Playwright/CDP mouse/keyboard automation; physical trackpad and OS-level input are outside this page-automation report. No DOM dispatch drag used.
- Screenshots recorded, but automated assertions alone do not establish pixel-by-pixel equivalence with legacy.
- Checklist IDs identify the covered subset of each scenario; one passing row in this report does not close every subcondition of the larger checklist ID.

Page errors: 0.
