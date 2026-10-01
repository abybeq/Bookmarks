# Независимые проверки Helium

На окончательной production-сборке **28/28 основных и 8/8 edge-сценариев прошли**, page errors: 0. Helium `154.0.8037.57`; результаты 1 октября UTC соответствуют 30 сентября в локальной timezone. Все собственные контексты закрыты после завершения; личные профили не использовались.

Main: `newtab-p20jcwzp.js`, SHA-256 `d96567e63f49c240ed333e5912b0dd544a31026f3678568d56047b93a042f503`. Background SHA-256: `97b5568c280b0b622b93b6f99966aca2def6d001974a1c40908e2655aa546301`. Все три основных набора и edge-набор содержат одинаковый main hash. 26 основных сценариев выполнены вместе; full export/import и selected export — каждый в чистом изолированном профиле.

Данные синтетические; Chrome bookmarks/history/tab groups и actual downloaded HTML проверялись через реальные browser API. Mouse/keyboard — trusted Playwright/CDP input в headed Helium. HTTPS назначения/favicon routes перехвачены локально. Это browser UI evidence; физический трекпад и OS clipboard им не подтверждены.

## Основные сценарии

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
| Real export download then import file chooser roundtrip | I01, I02, I05, I07 | pass |
| Selected export downloads only chosen folder tree and links | I06, I05, M01 | pass |

Источники: [aggregate](evidence/browser-agent/results-release-final-aggregate.json), [26 core](evidence/browser-agent/results-release-final-safe.json), [full download/chooser roundtrip](evidence/browser-agent/results-release-final-roundtrip.json), [selected download](evidence/browser-agent/results-release-final-selected-export.json). Название сценария и checklist IDs обозначают проверенный subset, а не все условия соответствующей строки; например icon-picker сценарий подтверждает click/query/reload, но не всю hover/cancel матрицу.

## Дополнительные edge-сценарии

| Проверка | Checklist | Результат |
| --- | --- | --- |
| Empty-root onboarding, Add bookmark/folder and cancel restore exact empty UI | N03, N04 | pass |
| Folder creation trims Enter/blur names and whitespace creates nothing | C03, C02 | pass |
| Current breadcrumb rename Enter/blur/Escape and noneditable root | N06, C05 | pass |
| Bookmark ShiftTab cycles edit fields without save and outside blur commits | C04, C06, K14 | pass |
| Delayed double Enter plus blur performs exactly one create and one update | C06 | pass |
| Long Unicode and special title/URL remain safe literal data with ellipsis | V03 | pass |
| Narrow360px long-label scroll keeps More and edge menus usable | V05 | pass |
| Secondary URL responds to native hover, keyboard focus and URL search match | V04 | pass |

Источники: [8 edges](evidence/edges/results-final.json), [script](../scripts/verify-edges.mjs), [360px scroll/menu screenshot](evidence/edges/narrow-scroll.png). Ellipsis подтверждён computed style и реальным overflow; распознавание пикселей glyph не выполнялось. Narrow coverage: только 360×480. Duplicate-write проверка задерживает реальные create/update на260ms через wrapper и проверяет persisted Chrome tree и ровно один вызов каждого метода.

## Точные новые контракты

- Repeated query→Escape→query сохраняет прежние DOM-объекты folder rows и освобождает hidden input focus. Search ranking/membership/title-highlight/folder-meta/icon changes сохраняют подходящие строки и query input; external title update сохраняет selected/keyboard-focused классы. External update другой строки сохраняет тот же inline input, active focus и caret.
- Saved Cat SVG задержан локальным route на200ms: первое видимое содержимое строки уже содержит точный inline SVG path. Зафиксировано individual requests `1`, catalog requests `0`, первый видимый кадр через 255.9ms. Это controlled-delay functional probe, а не production benchmark.
- Offline favicon: один abort, затем один recovery request; до recovery виден themed SVG, после оба same-domain изображения являются valid dataURI с naturalWidth>0. Старый row object сохраняется.
- Breadcrumb Enter/blur сохраняют trimmed name. Escape отменяет и остаётся в той же папке; root не редактируется. Первоначальный edge run выявил v3 regression: удалённый input позволял Escape перейти к global parent navigation. Исполнитель исправил propagation; окончательные 8 edges прошли. Две другие первоначальные ошибки были ошибками harness: empty fixture и попадание в область вне округлённого row. Исправлен реальный hit target, force click не использовался.

## Ограничения и отдельное evidence

[Coverage map](coverage-map.md) и все 140 строк [checklist](parity-checklist.md) сохраняют точные partial/pending подусловия. Не закрыты OS clipboard/cut/multiline, toolbar action/system page menu, физический trackpad/window cancellation, вся матрица 15 тем, ошибок/TTL/persisted favicon DB и все search/history/drag варианты. Desktop locked. Native chrome://newtab подтверждён отдельным [release smoke](evidence/release-verification.json).

Отдельные отчёты: [12 trusted drag](evidence/drag-native.json), [5 supplemental](evidence/supplemental.json), [8 парных UI сцен](evidence/visual-difference.json). Supplemental paste использует synthetic ClipboardEvent и реальные writes, не OS clipboard. Парное UI сравнение использует geometry и channel delta tolerance>8; это не PNG byte equality. Финальные performance серии ведёт основной исполнитель; функциональные assertions не заменяют timings.

Старые download crashes сохранены только как [sanitized history](evidence/browser-agent/helium-crash-summary.json). Latest final full roundtrip и selected export прошли; текущего blocked export нет. Историческое group→close→export/roundtrip также прошло отдельно в [v3](evidence/browser-agent/results-group-export.json) и [legacy](evidence/browser-agent/legacy/results.json). Причина старых crash не установлена.
