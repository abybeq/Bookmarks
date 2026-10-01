# Карта исходной версии

Изучен снимок `reference/legacy` из `reference/current-v2.zip`, зафиксированный 30 сентября 2026 года. Он включает незакоммиченные изменения v2; Git HEAD не заменяет этот снимок. Эта карта описывает код исходника, а не результаты проверки v3 в Helium. Конкретные проверки находятся в [parity-checklist.md](parity-checklist.md).

## Модули и границы переноса

| Исходный файл | Ответственность | Контракт и основной риск |
| --- | --- | --- |
| `manifest.json`, `background.js` | MV3, новая вкладка, action, меню страницы | Страница `newtab.html`; action и `Open better bookmarks` открывают новую вкладку. Только `storage`, `tabGroups`, `history`, `contextMenus`, `bookmarks`, `search`; host `https://a.favicon.im/*`. Worker не хранит UI-состояние. |
| `main.js` | Запуск, делегирование событий, paste/cut/delete, события Chrome | Тема и иконки папок загружаются до списка, IndexedDB и cleanup не блокируют его. Deferred keyboard/box/paste должны быть доступны к моменту заявленной интерактивности. Записи и browser events не должны конкурировать за рендер drag. |
| `modules/state.js` | Состояние страницы и Undo | Root `"2"` — Other Bookmarks; current folder, navigation, selection, inline drafts, drag, search и Undo живут в памяти. Undo 20 записей, срок 10 000 мс; нет восстановления после reload. |
| `modules/storage.js` | Chrome Bookmarks API, общий снимок, индекс, счётчики, Undo, настройки, favicon | Одно совместное `getTree`, invalidation на шесть видов событий, запрет публикации устаревшего снимка. Возвращаемые узлы без `children` и как копии. Write failures не являются пустыми данными или успешным Undo. |
| `modules/navigation.js` | Breadcrumb, history/hash, родитель, имя текущей папки | Root breadcrumb показывает общее число **ссылок** под root; папки не включены. Canonical ancestry для search/hash. Возврат к родителю клавиатурой восстанавливает фокус на папке, из которой вышли. |
| `modules/render.js` | Список, empty root, inline edit/create | Папки перед ссылками, отдельные секции, порядок каждого типа из Chrome. Вложенные папки показывают `folders ⋅ links`, обе величины рекурсивные. `renderVersion` отсекает устаревшую папку/поиск. Новый keyed UI должен сохранять draft/selection/focus. |
| `modules/search.js` | Поиск root subtree, ranking/highlight, история, keyed results | AND всех слов по title/URL, приоритет title, стабильный tie break. История от двух символов, первые 8, добавление 20; saved URLs исключаются. Старые запросы игнорируются после изменения query/выхода/повторного входа. |
| `modules/keyboard.js` | Фокус, диапазоны, shortcut dispatch | Shift+click переключает отдельную строку; Shift+arrows строит диапазон. Alt+arrows — порядок внутри типа; Cmd+arrows — соседняя секция. Поля и modal защищены от глобальных CRUD-shortcuts. Search имеет отдельные Ask targets (-1 Search, -2 ChatGPT). |
| `modules/interactions.js` | Меню, подтверждение delete, selection/box, folder icons, tab groups, keyboard reorder, drag | Общие операции нужны mouse/keyboard/drag. Сложные асинхронные групповые записи, отсутствие транзакций Chrome и геометрия preview — основные риски. |
| `modules/importExport.js` | Netscape HTML, download, parser | Импорт **добавляет** в текущую папку, считает папки и ссылки, пропускает toolbar wrapper. Экспорт текущей папки рекурсивный; выбранные папки экспортируются с детьми, затем выбранные ссылки. Нужны реальное скачивание и чтение файла. |
| `modules/moreMenu.js`, `newtab.html` | More, Customize/Import/Export/Feedback, menu/dialog markup | `inert` и `aria-expanded`; More open/close обратимы, Escape возвращает фокус. Import/Export скрыты в search. Feedback — существующий mailto, без автоматической отправки. |
| `modules/utils.js` | URL, safe strings, Chrome pages, иконки, уведомления | Search/Paste используют разные проверки URL; display URL не меняет сохранённый URL. Browser search через `chrome.search.query`; ChatGPT `https://chat.com/?q=…&submit=false`. 30 внутренних Chrome страниц. Уведомления 3500 мс + 200 мс скрытия. |
| `modules/font-awesome.js`, `modules/icon-search.js` | 1402 Font Awesome Solid, aliases, prefix/token icon search | Полный каталог 1 095 909 байт исходного JS подключён статически через utils и preload; это размер исходника, не latency. Новый lazy load обязан быстро разрешать сохранённые иконки до первого корректного кадра. |
| `styles.css`, `fonts`, `icons` | Визуальные токены, 15 тем, motion, assets | Контейнер 600 px, отступ сверху 140 px, строка 40 px, иконка 24 px, padding/gap 16 px, 16 px между секциями. System font для строк, Geist Mono 400 для метаданных/More/breadcrumb. Светлый/тёмный режим через OS. |
| `scripts/check-runtime.mjs` | VM import/DOM contracts, ranking/highlight, keyboard/menu/theme/icon | Многие assertions проверяют конкретный текст исходника. Переносить смысл, не regex старой структуры. |
| `scripts/check-performance.mjs` | Shared reads, invalidation, favicon startup, copy boundaries, box layout ordering | Доказывает отсутствие лишней работы и защиту кеша, не ускорение UI или реальный жест. |
| `scripts/check-drag-landing.mjs`, `scripts/check-drag-browser.js` | Preview lifecycle, delayed save, selection handoff, invalid targets | Скриптовые drag events, даже в браузере, не являются доказательством физического drag. Старый browser check содержит устаревшие ожидания dwell 180 мс; актуальный исходник использует 300 мс. |
| `PRIVACY.md`, `THIRD_PARTY_NOTICES.md`, `fonts/OFL.txt`, `icon-sources/font-awesome-solid/LICENSE.txt` | Приватность и лицензии | Сохранить доменные favicon requests без referrer, локальную историю и отсутствие analytics. Все лицензии включить в ZIP. `store/` и дизайн-исходники не нужны runtime. |

## Точные контракты данных

- Root manager и bookmark search ограничены поддеревом Other Bookmarks (`"2"`), не Bookmarks Bar (`"1"`). Общий tree snapshot содержит всё дерево, но индекс строится только для `"2"`.
- `chrome.storage.local.theme`: строка, default `frost`. Ключи в порядке picker: `frost`, `default`, `blue`, `lavender`, `slate`, `mint`, `sage`, `sand`, `amber`, `terra`, `mocha`, `rose`, `blush`, `orchid`, `violet`. `default` снимает `body[data-theme]`, `frost` устанавливает его. Названия UI: Default color, Grey default color, Blue, Cool grey, Grey, Aqua, Green, Viridian, Citron, Orange, Apricot, Rose, Pink, Fuchsia, Violet.
- `chrome.storage.local.folderIcons`: объект `{ [bookmarkFolderId: string]: iconName }`. Default `folder-closed` хранится отсутствием ключа; известные старые имена разрешаются каталогом. Новые ID после Undo удаления требуют переноса соответствия, включая потомков.
- IndexedDB `faviconCache`, version 2, object store `favicons`, keyPath `domain`, запись `{ domain, dataUrl, timestamp }`, TTL 7 суток для persisted read. Memory map и pending map разделяют запросы по hostname. Cache disposable; theme/custom icons не disposable.
- `searchHistory` удаляется из `chrome.storage.local` и localStorage на idle; новые search queries не записываются. История браузера удаляется только явным Delete result, Undo истории отсутствует.
- Undo типов `delete`, `create`, `edit`, `move`, `createFolderFromSelected` — только текущая страница. Deleted subtree snapshot включает IDs, parentId, index, title, URL, детей; restore создаёт новые IDs. Import, theme, folder-icon change, browser-history deletion не создают Undo.
- Cut — копирование URL прямых выбранных ссылок и последующее удаление с Undo. Это не буфер bookmark IDs; paste создаёт новую ссылку. Папки в copy/cut не копируются рекурсивно. Групповые URL соединяются `\n`.
- Chrome API не обеспечивает транзакцию списка writes. Новая реализация должна журналировать реально завершённые изменения, перерисовывать реальное дерево после partial failure и не уничтожать сохранившиеся данные при Undo.

## Drag: параметры из актуального снимка

| Сценарий | Исходное поведение |
| --- | --- |
| Ссылка над папкой | Вложение активируется немедленно, вся строка папки принимающая цель. |
| Папка или mixed selection над центром папки | Вход после 300 мс и проверки ancestry; край до входа 10 px, во время nesting 5 px. |
| Breadcrumb parent | Ссылки сразу; folder/mixed после 100 мс. Сам/потомок запрещены. |
| Выход из nesting в before/after | 300 мс cancellable dwell; быстрый re-entry отменяет exit; переход к следующей папке в nesting не перезапускает dwell. |
| Preview | Полная строка без URL/count metadata; multi title с pluralization и count. Компактный круг 48 px с count. Shadow сохраняется до handoff. |
| Reorder | Только одинаковый тип, initial source slot, full-window горизонтальный hit area для строк. Последний after-slot принимает пустое место под списком; прочее пустое место отменяет. |
| Landing | 200 мс, 0 при reduced motion; preview живёт до завершения и записи/рендера, и animation. Independent landing background не исчезает с list render. |
| Multi landing/return | Одна stacked строка → раскрытие 220 мс, сохраняется selected fill; даже при no-op возврате на исходное место. Source order из дерева. |
| Cancel | Escape, blur, dragend, invalid drop возвращают на исходное место; cleanup ghost/slot/timers/listeners; обычный Escape не должен увести к родителю. |

## Найденные дефекты исходника и проверки исправлений

Это выводы из кода, воспроизведение в Helium пока не выполнено. Они не являются требованием сохранить ошибку в v3.

| ID | Кодовая причина | Требование к новой версии |
| --- | --- | --- |
| L01 | `main.js.deleteItem`, cut и multi-delete сохраняют Undo до результата; failed items остаются в snapshot Undo. | Undo восстанавливает только действительно удалённые items; без duplicates при failed/partial delete. |
| L02 | `createFolderFromSelectedLinks` не ловит отказ одного `move`; Undo записывается только после всех moves. | Journal partial success, понятная ошибка и безопасная отмена; не оставлять необратимый частичный перенос. |
| L03 | Undo `createFolderFromSelected` ловит failed move, потом безусловно `removeTree(folderId)`. | Удалять созданную папку только когда в ней нет не восстановленных исходных items; предотвращать потерю. |
| L04 | Restore subtree создаёт новые IDs, `folderIcons` не входит в snapshot и не remap. | Сохранять custom icons удалённой папки и всех её детей после Undo. |
| L05 | `initializeHistoryState` запускает async restore без await, затем replaceState ещё root state. | Deep-link startup и Back/Forward всегда имеют canonical правильный state. |
| L06 | `folderIcons` меняется в memory до успешного storage.set; нет storage.onChanged listener. | Rollback failed save, merge concurrent updates; внешний theme/icon change согласован между страницами. |
| L07 | Multi-copy/cut выдаёт newline URL list; paste распознаёт только один URL. | Зафиксировать как ограничение legacy; если добавлен multi-paste, проверить каждый URL, порядок, partial failure и единый Undo и описать исправление. |
| L08 | `showBodyContextMenu` не проверяет search; запускает inline mode, но renderItems в search прекращается. | Search не должен открывать невидимое inline создание; видимые create actions должны работать либо быть скрыты. |
| L09 | Multi-delete игнорирует результаты; create Undo сообщает success, игнорируя delete failures; delete Undo success count может завышаться. | Accurate partial result/message и безопасный остающийся Undo; UI соответствует tree. |
| L10 | `moveFocusedItems` не перерисовывает в catch; onMoved suppressed во время reorder. | Refresh после partial reorder; selection/focus соответствуют реальным IDs. |
| L11 | Clipboard fallback игнорирует boolean `execCommand('copy')` и может удалить ссылку при неудачном copy. | Cut удаляет только после подтверждённого копирования; denied clipboard сохраняет данные. |
| L12 | Старый browser drag check ждёт 180 мс, а актуальные вход/выход равны 300 мс. | Актуальные параметры в новых tests; не принимать старый тест как доказательство v3. |
| L13 | Read helpers превращают API error в `[]`/`null`; unknown theme хранится без validation. | Distinguish read error/empty; recover без уничтожения настроек, безопасный default для повреждённого storage. |
| L14 | `<title>` fetch ограничен CORS/permissions, pasted Added notification идёт до create success. | Fallback hostname без новых broad permissions, уведомление о фактическом результате создания. |
| L15 | Keyboard handler после selected Enter продолжает focused activation; после selected Backspace продолжает focused deletion. | Одно key event вызывает одну selected operation; второй link не открывается и повторное удаление не создаёт лишнего Undo. |

## Порядок проверки

Сначала rules и operation journal в tests (cycle/no-op/partial/Undo), затем реальный Chrome tree+storage в отдельном Helium profile, затем physical selection/drag/keyboard и visual comparisons. Снимки и результаты legacy являются исходными ожиданиями; успешная сборка или кодовая карта не закрывают ни один пункт реального Helium.
