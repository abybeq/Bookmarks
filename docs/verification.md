# Проверки локальной v3

Работа выполнена в отдельном репозитории `extension v3`, ветка `codex/v3`. Закладки остаются в Chrome API; темы, тексты, CSS, Geist Mono и исходные иконки сохранены. Перенесены CRUD, inline edit, навигация, поиск закладок/истории, выделение, клавиатура, drag, Undo, More, темы, picker, HTML import/export и фоновые entrypoints. Исправлены обнаруженные гонки и частичные отказы сохранения без добавления продуктовых функций.

## Подтверждённые результаты

Таблица ниже описывает первоначальную серию. Последующий проход проверил дополнительные условия и исправил SVG clicks, pending icon Escape и отказ export read. Актуальные результаты и hashes: [additional-verification.md](additional-verification.md).

Все браузерные проверки выполнялись в отдельном headed Helium 154.0.8037.57 с синтетическими закладками и историей. Личный профиль не использовался. Native mouse/keyboard здесь означает ввод средствами Playwright/CDP, создающий trusted browser events; это не ручная проверка человеком на трекпаде.

| Проверка | Результат и граница доказательства |
|---|---|
| Strict TypeScript и Svelte | Нет ошибок и предупреждений |
| Vitest | 62 теста в 6 файлах: операции, частичный отказ, Undo, кеш, настройки, поиск, навигация, клавиатура и inline retry |
| Браузерные сценарии | 28/28, без page errors; CRUD, поиск/история, DOM identity, drafts/focus, настройки после перезапуска, реальные downloads и import roundtrip, selected export, native tab groups |
| Native drag | 12/12, trusted dragstart/drop; single/group/mixed, nesting/dwell/re-entry, breadcrumb, Escape, no-op, reduced motion, slow/refused save, Undo и повторный перенос |
| Дополнительные гонки | 5/5; concurrent icon merges, partial delete survivor, removed ancestor, keyboard repeat/navigation, captured paste origin. Последняя проверка использует ClipboardEvent, системный clipboard не доказан |
| Дополнительные детали UI | 8/8; empty root Add/Cancel, breadcrumb rename Enter/blur/Escape, folder trim, ShiftTab/blur commit, delayed double Enter, literal Unicode/ellipsis, 360×480 menu/scroll, hover/focus URL. Исправлена регрессия Escape, одновременно отменявшего rename и открывавшего родителя |
| Парные UI снимки | 8 сцен / 16 PNG: одинаковая геометрия; нет отличающихся пикселей при сравнении RGB с порогом 8 |
| Сохранённая редкая иконка | При задержке локального SVG 200 ms точные inline paths присутствуют уже в первом видимом кадре. Полный каталог до открытия picker не запрашивается |
| Favicon при отказе | Видимый локальный fallback при network abort, последующее восстановление data URI на той же строке без потери её identity |
| Производительность | Полные production-версии, пять warm-наборов × 12, drag на трёх × 12 single/pair и три process-restart набора × 5 пар; медианы, p95, память и ограничения в [performance.md](performance.md) |

Подробная матрица из 140 строк: [parity-checklist.md](parity-checklist.md). `partial` означает подтверждённую часть конкретного сценария; таблица выше не превращает остальные условия в `pass`. [coverage-map.md](coverage-map.md) связывает проверки с кодом и отчётами. [browser-findings.md](browser-findings.md) описывает браузерные прогоны и исправленные дефекты.

## Локальный пакет

`npm run validate` проверяет типы, тесты, production build и создаёт `releases/better-bookmarks-3.0.0-local.zip`. `npm run test:release` проверяет SHA-256, ZIP integrity, MV3 manifest, неизменные permissions/host permissions и наличие privacy/font/artwork/framework licenses. Затем загружает именно распакованный ZIP в новый профиль Helium, проверяет настоящий `chrome://newtab/` override, empty root, native создание, переход и поиск, отсутствие page/CSP errors. Контрольная сумма и точные результаты сохранены в [release-verification.json](evidence/release-verification.json).

ZIP SHA-256: `3f6c408b20866c14ea8e6eee5365be2d52662925c6f7854c813474f1f6580468`. Main JS SHA-256: `106b4da52d00661cf91128f13b4157c2af31a6d58aa99d2c51d8163d03159280` (`newtab-BdIF9uBJ.js`). Дополнительные проверки окончательной сборки — [additional-verification.md](additional-verification.md). Первоначальные полные измерения и visual pairs сохранены с собственными hashes; это исторические доказательства до трёх узких исправлений.

Dev-ID отдельной версии отличается от установленной v2. Совместимость ключей `theme`, `folderIcons` и favicon DB предназначена для обновления под тем же ID; автоматический перенос между двумя Dev-ID не выполнялся.

## Ограничения и исходные файлы

После разблокировки desktop CUA проверила native toolbar action и системное page context menu, включая пробуждение worker. Actual OS clipboard проверен отдельно: native context Copy и witness textarea, затем Clipboard API + trusted Cmd+V/X/Z в официальном Helium. Trusted window blur при отключённой focus emulation отменяет drag без mutation. Физический trackpad, OS external file drag и системная кнопка Cancel chooser остаются вне проверки. Подробнее: [additional-verification.md](additional-verification.md).

В большом раннем прогоне Helium падал при download; isolated roundtrip и selected export на финальной сборке прошли. Причина прежних падений не приписана расширению. Полная ручная матрица всех сочетаний ошибок, отмен и размеров viewport не заявляется выполненной; конкретные остатки указаны в checklist.

`reference/current-v2.zip` содержит точный снимок 96 файлов с SHA-256 `61e178cc19c85e4b83321b8372b2550898df45081ca31d0054d6c5261f576d17`. ZIP и распаковка совпадают с baseline. Проверка оригинального v2 обнаруживает единственное внешнее отличие `.impeccable/hook.cache.json`; этот вспомогательный кеш не сбрасывался. Остальные 95 файлов совпадают. Код v2 и сайт не редактировались в рамках этой работы; для сайта отдельная исходная hash-матрица не снималась. `verify:source` намеренно возвращает exit 1 при этом внешнем отличии: [source-verification.json](evidence/source-verification.json).

Ничего не опубликовано, в Store не отправлено, личная установленная версия не заменялась. Пакет предназначен для локального просмотра; точные остатки матрицы и ограничения More сохранены отдельно.
