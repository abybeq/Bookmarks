# Дополнительные проверки v3

После разблокировки macOS проверены оставшиеся системные действия и дополнительные условия поиска, клавиатуры, оформления, импорта/экспорта, drag, Undo и сохранности данных. Все данные синтетические, профили находятся только внутри v3/output. Личный профиль, установленная версия и сайт не изменялись.

## Исправленные дефекты

1. Клик по SVG/path игнорировался, потому что helper принимал только HTMLElement. Теперь он принимает Element и находит HTML-кнопку/строку через closest. Trusted path clicks подтверждают открытие папки, контекстное меню, internal/search link activation и сохранение default icon.
2. Escape во время lazy icon catalog load не отменял pending меню. Pending состояние теперь входит в проверку открытого меню; отмена инвалидирует ответ и его ошибку. Successful/503 replies после Escape/outside не открывают picker и не показывают устаревшую ошибку; retry работает.
3. Отказ чтения вложенной папки превращался в пустой список и скачивался неполный export с сообщением успеха. Export теперь использует strict children reads и native get для названия/selected IDs. При отказе — Export failed, zero downloads, исходные закладки на месте.

Strict TypeScript/Svelte: 0 errors/warnings; Vitest: 62/62 в 6 файлах; production build/package завершены. Независимый read-only review этих изменений не обнаружил дополнительных actionable ошибок.

## Доказательства окончательной сборки

Main JS SHA-256: `106b4da52d00661cf91128f13b4157c2af31a6d58aa99d2c51d8163d03159280` (`newtab-BdIF9uBJ.js`). В каждом report записан точный hash; разные этапы не объединяются в утверждение об одной сборке.

| Набор | Результат | Подусловия и evidence |
|---|---|---|
| Основной browser повтор | 28/28, 0 errors | CRUD, search/history, inline retry/identity, navigation, settings restart, native tab group: [aggregate](evidence/browser-agent/results-additional-aggregate.json). 26 safe scenarios, actual root roundtrip и mixed-selected export — три отдельных прогона с одинаковым final hash. |
| Search/History/Selection/Keyboard | 22/22, 0 errors | Ранжирование Unicode и безопасная подсветка; 30 внутренних страниц и 107 keywords; deep Show in folder; history pagination/races/refusal; reverse+Shift box; scroll/menu/Escape; SVG activation и pending picker: [search-keyboard](evidence/search-keyboard.json). |
| Themes/Icons/More | 15 pass +1 partial,0 errors | Все 15 тем в light/dark (30 палитр), 1 402 иконки, 6 колонок, search/keyboard/clamp/default/refused save; отмена запоздалого ответа success/503 и retry: [customization](evidence/customization.json). More limitations ниже. |
| Actual OS clipboard | 4/4,0 errors | Один URL/404 fallback/Undo; multiline/plain text; input/modal exclusion; focused Copy/Cut → Paste → две Undo с точным tree/order: [clipboard](evidence/clipboard.json). Clipboard API и trusted browser keys, без synthetic ClipboardEvent. |
| Drag remaining edges | 7/7,0 errors | Выделение трёх несмежных ссылок: preview/count/48 px и ghost 1 px; self/group no-op; удаление target; middle/last native failure + Undo; actual trusted window blur и breadcrumb delay: [drag-edges](evidence/drag-edges.json). |
| Import/export edges | 6/6,0 errors | Повтор same filename/reset; empty file choice; ordinary wrapper/alternate folder; nested filename и специальные titles/URLs; отказ current-title/nested/selected read не скачивает файл: [transfer-edges](evidence/transfer-edges.json). |
| Native page menu after stopped worker | 1/1,0 errors | CUA context menu Open better bookmarks wakes worker and renders manager: [native-final](evidence/native-desktop-final.json). |
| Actual release ZIP | Pass | SHA/ZIP/licenses/unchanged permissions;actual unzipped chrome://newtab override,creation/navigation/search,no page/CSP errors: [release](evidence/release-verification.json). |

Дополнительные **22/22 mutations/cache** выполнены перед узкими SVG/export fixes на исходном hash `d96567e6…`: first/middle/last Group/Delete-Undo/Import failures; безопасный retry/icons remap; missing restore parent; delayed import scope; IDB warm/TTL/v1 upgrade/blocked/nonimage/hostname-only/no Referer: [mutations](evidence/mutations.json). Обработчики mutations/cache не менялись после этой серии; результаты не переименованы в final-build run.

Предыдущие **6 native checks** подтвердили toolbar/page action,worker wake,OS singular/newline Copy и Cut/Undo: [native-desktop](evidence/native-desktop.json). CUA single-URL paste в копии приложения была inconclusive; последующая clipboard suite официального Helium закрыла этот пробел. Для изоляции native CUA использована копия установленного Helium с изменёнными bundle identity/signatures, без изменения browser application code; она не использовалась для замеров. Физический трекпад не имитируется этими claims.

## Повтор производительности после исправлений

Окончательная сборка: 1 000 flat × 12 paired alternating repeats, другие тестовые браузеры закрыты, официальный установленный Helium. Для warm startup исключено первое открытие, visible включает все 12. Остальная методика совпадает с первоначальной серией: [raw report](evidence/performance-additional.json),[полная историческая серия](performance.md).

| Метрика, медиана | v2 | v3 |
|---|---|---|
| Готовность к клавиатуре, warm (11) | 81.0 ms | 48.8 ms |
| Видимые строки (12) | 65.5 ms | 49.1 ms |
| Переход в папку (12) | 38.7 ms | 39.1 ms |
| Поиск 12 символов (12) | 422.9 ms | 424.5 ms |
| Cmd+A (12) | 23.8 ms | 23.1 ms |
| Retained JS heap после GC (12) | 3.39 MiB | 2.35 MiB |

Search/navigation/select в этом наборе практически равны; startup и retained JS heap ниже. Это не доказательство универсального выигрыша. Первоначальная полная серия на пяти наборах сохраняет отдельные ограничения: 50-bookmark search +8.1 ms; large-flat/nested search около +1.6%/+1.5%; large-flat retained JS heap 12.9 против 6.9 MiB. Все пять datasets/drag/cold не повторялись после трёх узких fixes. Hardware cold disk/OS, RSS и другое оборудование не измерены.

## Известные ограничения

More partial: opening folder row context menu leaves More open; Escape closes/inert/aria correctly but focus is BODY rather than toggle. Synchronous keyboard entry focus is also a legacy limitation. Source соответствует v2; эти подусловия не названы pass. Theme save refusal safely rolls back persisted color but has no visible notification — также существующее v2 поведение. Новые продуктовые действия не добавлялись.

Нативные default-provider query/ChatGPT send не выполнялись: проверены capture/encoded URL с локальным ответом. External HTTPS Cmd-click не доказан из-за Helium routing; same-origin/native internal activation доказаны. Физический трекпад, OS external drag и OS Cancel chooser не проверены. Empty chooser selection не приравнивается к нажатию Cancel. Полные timer/frame,all-event/error/motion permutations не объявляются проверенными: актуальная [coverage-map](coverage-map.md).

Первый blur harness неверно оставлял Playwright focus emulation включённой: actual blur = 0, поэтому drop законно сохранялся. При отключении emulation происходил trusted actual blur и drag отменялся без writes: [probe](evidence/drag-blur-probe.json). Это исправление стенда, не приложения.

Ранние transfer runs закрывали Helium при download; причинная связь с расширением не установлена. Final fresh-profile transfer 6/6 passed,raw previous runs сохранены в report. Actual root roundtrip и mixed-selected download дополнительно повторены на окончательном hash и прошли. Исторические downloads также сохранены. Новое Zip integrity и actual install smoke завершены.

Original v2 snapshot и 96 files целы; external original drift только `.impeccable/hook.cache.json`, он не сбрасывался. Site baseline checksum не снимался. Ничего не опубликовано и не отправлено в Store.

ZIP SHA-256: `3f6c408b20866c14ea8e6eee5365be2d52662925c6f7854c813474f1f6580468`. Пакет: [better-bookmarks-3.0.0-local.zip](../releases/better-bookmarks-3.0.0-local.zip).
