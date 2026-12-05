# Better Bookmarks

A Chromium extension that turns each new tab into a bookmark manager. It works with the bookmarks already saved in your browser, so every change also appears in the browser's own bookmark manager.

Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/better-bookmarks/japemljmgniakiecpfjnhlchkplmcien).

## Features

- Create, edit, move and delete bookmarks and folders, with inline editing in the list
- Search bookmarks and browsing history, or send the query to the browser's default search engine
- Move through folders and search results with the keyboard
- Reorder with drag and drop, or select several items and act on them together
- Import and export bookmarks as HTML
- Open a folder or the selected links in a tab group
- Pick a folder icon from 1,402 Font Awesome icons
- Choose one of 15 color themes, each with a light and a dark variant
- Undo bookmark changes made during the current session
- Optional two-way sync with Raindrop.io: collections appear as folders next to your own

## Usage

- Open a new tab, click the extension icon, or choose **Open better bookmarks** from a page's context menu.
- Start typing to search. The arrow keys move through results, **Enter** opens one, and **Escape** leaves search or goes back to the parent folder.
- Right-click a bookmark, folder or empty space for actions such as editing, importing, exporting and changing the theme.
- **Cmd/Ctrl+Z** undoes the last supported bookmark change.

Importing adds bookmarks to the current folder. Deleting a history result removes that URL from browser history.

## Build from source

You need Node 22 and npm. Dependency versions are pinned in `package-lock.json`.

```sh
npm ci
npm run build
```

Then open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the `.output/chrome-mv3` folder.

The project uses [WXT](https://wxt.dev), [Svelte 5](https://svelte.dev) and TypeScript. `npm run typecheck` and `npm test` run the type checks and unit tests.

## Documentation

- [Privacy policy](PRIVACY.md) explains how bookmarks, history, settings and website icons are handled.
- [Third-party notices](THIRD_PARTY_NOTICES.md) list the bundled fonts, icons and libraries.
- [Raindrop sync](docs/raindrop-sync.md) explains how sync decides what to send, delete and reorder.
- [Architecture](docs/architecture.md), [performance](docs/performance.md) and [verification](docs/verification.md) describe how the extension is built and tested.
- [Development notes](docs/development.md) cover the full check suite, Store packaging and browser tests (in Russian).

## Previous version

The code of version 2 (plain JavaScript, no build step) is kept under the [`v2-final`](https://github.com/abybeq/Bookmarks/tree/v2-final) tag.
