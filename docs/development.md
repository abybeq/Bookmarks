# Разработка Better Bookmarks v3

Рабочая версия Better Bookmarks на WXT, строгом TypeScript и Svelte 5. Сохранены исходные темы, шрифты, английские тексты, структура списков, поиск, меню, inline edit, клавиатура и нативное перетаскивание. Закладки браузера остаются источником данных.

Рабочая папка — `extension`, Git-ветка — `main`, репозиторий — `abybeq/Bookmarks`. Код v2 сохранён в GitHub-теге `v2-final`. Сайт лежит в соседней папке `../site` и собирает демо из исходников этой папки. Исходный снимок v2 сохранён в `reference/current-v2.zip`, контрольные суммы — в `reference/baseline.json`.

## Запуск и сборка

Нужны Node 22.22.3 или совместимый Node 22+, npm и Python 3 для ZIP. Версии зависимостей зафиксированы в `package-lock.json`.

```sh
python3 -m zipfile -e reference/current-v2.zip reference/legacy
npm ci
npm run validate
```

`validate` проверяет TypeScript и Svelte, запускает Vitest, собирает production-версию и создаёт `releases/better-bookmarks-3.0.0-local.zip` с SHA-256. Для этого нужен распакованный снимок v2 в `reference/legacy` (первая команда). Распакованное расширение находится в `.output/chrome-mv3`. Для разработки: `npm run dev`.

Локальная копия для Helium лежит в `releases/helium-v3` (папка не попадает в Git). Если она есть, `postbuild` после каждой сборки обновляет её; затем нажмите Reload у v3 на `chrome://extensions` и обновите открытые вкладки расширения. ID распакованного расширения зависит от пути к папке, поэтому не переносите папку установки: при новом пути получится новый ID с пустыми настройками. Для проверок с изменением данных загружайте сборку в отдельный тестовый профиль.

## Пакет для Chrome Web Store

`npm run package:store` выполняет `validate` и создаёт `releases/better-bookmarks-1.0.3-review.zip` с SHA-256. В Store-пакете название — `better bookmarks`, версия — `1.0.3`; локальная сборка сохраняет название `better bookmarks v3 (local)` и версию `3.0.0`. Разрешения и код совпадают. Проверка именно Store-архива: `node scripts/verify-release.mjs releases/better-bookmarks-1.0.3-review.zip`. Эти команды только подготавливают и проверяют ZIP; загрузка и публикация выполняются отдельно в кабинете Store. Статус релиза: [store/RELEASE-CHECKLIST.md](../store/RELEASE-CHECKLIST.md).

## Проверки в Helium

Скрипты используют установленный `/Applications/Helium.app`, headed browser, нативные закладки и отдельные профили внутри `output/`. Синтетические данные создаются только в этих профилях. Личный профиль они не используют.

```sh
npm run test:browser
npm run test:drag
npm run test:visual
npm run test:supplemental
npm run test:edges
npm run test:release
npm run test:more
node scripts/verify-search-keyboard.mjs
node scripts/verify-customization.mjs
node scripts/verify-mutations.mjs
node scripts/verify-transfer-edges.mjs
node scripts/verify-clipboard.mjs
node scripts/verify-drag-edges.mjs
npm run measure
npm run measure:drag
npm run measure:cold
npm run measure:scroll
npm run measure:favicons
npm run compare:visual
npm run verify:source
```

`test:drag` использует реальные события мыши и проверяет `isTrusted`. `test:visual` сохраняет пары снимков v2/v3. `measure` сравнивает полные production-версии на 50, 1 000 и 10 000 закладок; сырой отчёт — `output/performance.json`. Замеры запуска браузера и сетевого сервиса иконок в эти интервалы не входят. Для отдельного набора: `BB_PERF_DATASET=10000:flat npm run measure`; число повторов задаётся `BB_PERF_REPETITIONS`.

`verify:source` сравнивает распакованный снимок v2 с исходной папкой v2. По умолчанию это `../Archive/extension v2`, другой путь задаётся переменной `BB_V2_SOURCE`. При различии скрипт сообщает его и возвращает ненулевой код; файлы не исправляет.

Сравнение двух сборок v3. Соберите старую версию, скопируйте `.output/chrome-mv3` в папку внутри `output/` и передайте её в `BB_BASELINE`: тогда `measure` и `measure:drag` сравнивают «до» (эта папка) и «после» (текущая `.output/chrome-mv3`) вместо v2 и v3. Сырой отчёт можно направить в другой файл через `BB_PERF_OUTPUT` и `BB_DRAG_OUTPUT`. `measure:scroll`, `measure:favicons` и `compare:visual` работают только в этом режиме: прокрутка длинного списка, появление фавиконок с прогретым кешем и попиксельное сравнение 13 экранов.

Тестовые окна Helium открываются на встроенном экране MacBook, если подключён внешний монитор; позицию можно задать `BB_WINDOW_POSITION="x,y"` или отключить значением `default`. `BB_HEADLESS=1` запускает Helium без окон: так окна не забирают фокус клавиатуры, пока за компьютером кто-то работает. Сравнивайте только замеры, сделанные в одном режиме.

`measure:cold` перезапускает процесс Helium перед каждым открытием страницы на трёх наборах; запуск через Playwright учитывается отдельно от готовности страницы. Кеш ОС не очищается. Измерения запускайте последовательно, после закрытия других тестовых браузеров.

Первоначальное сравнение небольших DOM/Svelte-страниц воспроизводится так:

```sh
npm run compare:build
npm run compare
npm run build
```

Последний `build` удаляет сравнительные страницы из обычной сборки.

## Структура

- `src/entrypoints/newtab` — страница и сборка взаимодействий; `background.ts` — действие и фоновое меню.
- `src/components` — Svelte управляет секциями; действие `listRows.ts` сохраняет и обновляет строки папки по ID. Поиск использует такую же модель постоянных DOM-узлов в `src/modules/search.ts`. Выделение, фокус и drag-классы принадлежат контроллерам взаимодействий.
- `src/modules` — навигация, поиск, операции, Undo, меню, импорт и экспорт.
- `src/services` — безопасное сохранение настроек и favicon-кеш; `src/types` — контракты данных.
- `public` — исходный CSS, Geist Mono, локальные SVG. Полный каталог picker загружается при открытии; обычный запуск использует небольшую коллекцию иконок.
- `tests` — проверки операций, отказов, Undo, кеша, настроек, поиска и клавиатуры.

Обоснования и результаты: [архитектура](architecture.md), [производительность](performance.md), [проверки и ограничения](verification.md), [140 сценариев UX](parity-checklist.md), [карта покрытия](coverage-map.md), [дополнительные проверки и исправления](additional-verification.md). Публикация в Store требует отдельного запроса.
