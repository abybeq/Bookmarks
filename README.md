# Better Bookmarks v3

Основная рабочая версия Better Bookmarks на WXT, строгом TypeScript и Svelte 5. Сохранены исходные темы, шрифты, английские тексты, структура списков, поиск, меню, inline edit, клавиатура и нативное перетаскивание. Закладки браузера остаются источником данных.

Рабочая папка — `extension v3`, Git-ветка — `codex/v3`. С 30 сентября 2026 года v2 хранится в `../archive/extension v2` вместе с историей Git и незакоммиченными изменениями. Старый путь `../extension v2` — ссылка на эту v3: существующий проект и чаты Codex работают с основной версией. Сайт сохраняет прежнее демо в `site/demo/extension`; его сборка больше не копирует исходники расширения. Исходный снимок v2 сохранён в `reference/current-v2.zip`, контрольные суммы — в `reference/baseline.json`, подтверждение сохранности архива — в `docs/evidence/v2-archive.json`.

## Запуск и сборка

Нужны Node 22.22.3 или совместимый Node 22+, npm и Python 3 для ZIP. Версии зависимостей зафиксированы в `package-lock.json`.

```sh
python3 -m zipfile -e reference/current-v2.zip reference/legacy
npm ci
npm run validate
```

`validate` проверяет TypeScript и Svelte, запускает Vitest, собирает production-версию и создаёт `releases/better-bookmarks-3.0.0-local.zip` с SHA-256. Распакованное расширение находится в `.output/chrome-mv3`. Для разработки: `npm run dev`.

Рабочая v3 уже установлена в Helium из `releases/helium-v3`, ID `ealmihpgmlfjkgnembhnbnimdkaajmdj`. `postbuild` обновляет эту папку; после сборки нажмите Reload у v3 на `chrome://extensions` и обновите открытые вкладки расширения. Не переносите папку установки и не переустанавливайте расширение: стабильные путь и ID сохраняют настройки. Старые установки Better Bookmarks выключены. Для проверок с изменением данных загружайте сборку в отдельный тестовый профиль.

## Пакет для Chrome Web Store

`npm run package:store` выполняет `validate` и создаёт `releases/better-bookmarks-1.0.3-review.zip` с SHA-256. В Store-пакете название — `better bookmarks`, версия — `1.0.3`; локальная установка сохраняет название `better bookmarks v3 (local)`, версию `3.0.0`, путь и ID. Разрешения и код совпадают. Проверка именно Store-архива: `node scripts/verify-release.mjs releases/better-bookmarks-1.0.3-review.zip`. Эти команды только подготавливают и проверяют ZIP; загрузка и публикация выполняются отдельно в кабинете Store. Статус релиза: [store/RELEASE-CHECKLIST.md](store/RELEASE-CHECKLIST.md).

## Проверки в Helium

Скрипты используют установленный `/Applications/Helium.app`, headed browser, реальные закладки и отдельные профили внутри `output/`. Синтетические данные создаются только в этих профилях. Они не используют личный профиль.

```sh
npm run test:browser
npm run test:drag
npm run test:visual
npm run test:supplemental
npm run test:edges
npm run test:release
node scripts/verify-search-keyboard.mjs
node scripts/verify-customization.mjs
node scripts/verify-mutations.mjs
node scripts/verify-transfer-edges.mjs
node scripts/verify-clipboard.mjs
node scripts/verify-drag-edges.mjs
npm run measure
npm run measure:drag
npm run measure:cold
npm run verify:source
```

`test:drag` использует реальные события мыши и проверяет `isTrusted`. `test:visual` сохраняет пары снимков v2/v3. `measure` сравнивает полные production-версии на 50, 1 000 и 10 000 закладок; сырой отчёт — `output/performance.json`. Замеры запуска браузера и сетевого сервиса иконок в эти интервалы не входят. Для отдельного набора: `BB_PERF_DATASET=10000:flat npm run measure`; число повторов задаётся `BB_PERF_REPETITIONS`.

`verify:source` отдельно проверяет архив v2 и распакованный снимок. При внешнем изменении исходного каталога сообщает различие и возвращает ненулевой код; файлы не исправляет. До переноса в архив уже отличался служебный `.impeccable/hook.cache.json`; перенос сохранил все 2 147 файлов без изменений.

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

Обоснования и результаты: [архитектура](docs/architecture.md), [производительность](docs/performance.md), [проверки и ограничения](docs/verification.md), [140 сценариев UX](docs/parity-checklist.md), [карта покрытия](docs/coverage-map.md), [дополнительные проверки и исправления](docs/additional-verification.md). v3 используется как основная локальная версия. Публикация в Store требует отдельного запроса.
