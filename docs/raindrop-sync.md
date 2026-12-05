# Raindrop sync

Optional two-way sync with [Raindrop.io](https://raindrop.io). Product decisions were made on 2026-12-04; the research and the decision list are in the project's Claude Doc "Синхронизация с Raindrop: ресерч".

## Model

Raindrop is the main copy. Each Raindrop root collection is a top-level folder in the extension's root (the browser's "Other bookmarks"). At the root, synced folders form their own group above the other folders, with Unsorted first; there is no label and no per-row mark. Linked folders are ordinary browser bookmark folders, so the rest of the UI works on them unchanged.

- Connecting adds every root collection as its own folder, plus Unsorted. Nothing is merged; a local folder with the same name stays separate.
- Only top-level folders sync, with everything inside.
- Dragging a folder from the local group into the synced group (or **Sync** in its menu) uploads it. The extension works as a way to manage Raindrop: the synced group always shows every Raindrop collection. Dragging a synced folder into the local group (or into a local folder, or **Stop syncing** in its menu) asks first ("Stop syncing Design?"), then deletes the collection in Raindrop; its bookmarks go to Raindrop Trash and the folder stays in the browser as a local folder. Clicking outside the question or Escape puts the folder back. Moving a folder up shows "Folder started syncing". Earlier builds could keep a collection in Raindrop while hiding it, which made a new collection each time the folder was dragged back up; that option is gone.
- Dragging into the synced group uploads without a question, whatever the size. "Sync" in the menu asks first above 50 bookmarks. If the background cannot start syncing a dragged folder, it goes back to its old spot with a toast.
- Unsorted is pinned first with the inbox icon. It cannot be dragged, renamed, re-iconed or deleted, and folders cannot be dropped into it (Raindrop's Unsorted holds bookmarks only). Read-only shared collections are pinned the same way, and browser edits inside them are reverted.
- A collection deleted in Raindrop deletes its browser folder. A bookmark or folder deleted in the browser goes to Raindrop's Trash. Trash is not shown.
- Bookmarks directly in the root are never synced.
- When both sides changed the same field of the same item, Raindrop wins. Different fields merge.
- Raindrop keeps links and subcollections as two separate lists. Each list's order syncs; how folders and links are mixed inside a browser folder stays in the browser.
- Tags, notes, covers and highlights are not shown and are never overwritten: updates send only title, link, collection and order.

Moves follow from the model: a bookmark or subfolder moved out of linked folders goes to Raindrop's Trash (in this UI that only happens through the breadcrumb or the browser's own bookmark manager); moved in, it is uploaded; between linked folders, it moves in Raindrop. A linked top-level folder moved into a local folder deletes its collection in Raindrop (more than 50 bookmarks wait for a yes). A subfolder dragged to the root becomes a root collection.

Status: hovering the "N bookmarks" row shows "Synced 2m ago" at its right end; that text is the Sync now button and reads "Syncing…" while a sync runs (visible without hovering, like errors). "Sync failed", "Sign in to Raindrop" and "Sync paused" stay visible without hovering.

## Disconnect

Disconnect asks first ("Disconnect Raindrop?"), sends the last browser edits, then removes the synced folders from the browser; they stay in Raindrop and come back on the next sign-in, so reconnecting never makes duplicates. If that last sync fails (other than for sign-in), Disconnect stops and nothing is removed. Local folders are not touched.

## Undo and the groups

- Undo puts items back where they were, in the same group. A deleted synced folder comes back in the synced group; a folder dragged up or down goes back to its old group, even when the drag did not change its place in the browser.
- Sync remembers for 10 minutes which bookmarks it sent to Raindrop Trash (`state.trashed`). When Undo brings one back, sync moves the same Raindrop item out of Trash (`PUT /raindrop/{id}` with a collection, checked live: tags and notes are kept) instead of uploading a copy. A deleted collection itself cannot come back, so a new one with the same name is made.
- Undo recreates deleted items with new browser ids. The page sends the old and new ids (`raindrop:restore`) and sync renames its records (`renameLocalIds`), so an Undo before the deletion was synced changes nothing in Raindrop.
- Breadcrumb drops follow the same rules as rows: a synced subfolder dropped on the root crumb lands at the end of the synced group (it stays in Raindrop as a top-level collection); local items dropped on a synced folder's crumb upload without a question; a synced subfolder dropped on a local folder's crumb asks "Stop syncing …?".

## When it runs

| Trigger | Mode | What happens |
| --- | --- | --- |
| Every minute (`chrome.alarms`) | quick | Downloads only collections that changed, syncs both ways, no "Syncing…" |
| New tab opened or brought back into view (at most every 15 s) | quick | Same |
| More → Raindrop → Sync now, or the "Synced 1m ago" button | quick | Same, with "Syncing…" on screen |
| Connecting, and the first run after an hour | full | Downloads every collection |
| Any browser bookmark event | push, 0.5 s after the last event | No download; sends browser edits only |

## Speed

- Up to 6 requests run at once (`PARALLEL_REQUESTS`); 6 parallel requests answer in about the time of one. Pages of a long collection are requested together once the first page gives the total.
- Quick runs compare Raindrop's markers with the ones saved after the last complete run (`state.marks`): the collection's `lastAction|lastUpdate|count`, and the user's `lastUpdate` for Unsorted. A collection with the same marker is taken from the saved state instead of downloaded. Collections shared by someone else are always downloaded. Every hour a run downloads everything anyway (`FULL_READ_EVERY_MS`).
- When reading everything with `/raindrops/0` takes fewer requests than reading collections one by one, it is used for this account's own collections. Each bookmark carries its collection and `sort` (larger comes first). A collection whose bookmarks do not add up to its count is read on its own.
- Deletions and plain moves go out in one request per 100 bookmarks (`DELETE` / `PUT /raindrops/0` with `ids`).
- Raindrop allows 120 requests a minute. A quick run with no news costs 4.

If one run would delete more than 50 bookmarks on either side, nothing is written and the page asks "Delete N bookmarks?". **Delete** runs the sync with the deletions. **Keep** forgets the links of the missing items, so the next sync restores them on the side where they were deleted.

## Code

| File | Role |
| --- | --- |
| `src/sync/engine.ts` | `reconcile()`: three-way comparison of browser, Raindrop and the saved state; pure, tested with fakes |
| `src/sync/order.ts` | Fewest-moves planning (longest increasing run) and slot filling for mixed folders |
| `src/sync/raindropApi.ts` | HTTP client: pacing under 120 requests/minute, retries, 401 → token renewal |
| `src/sync/auth.ts` | Sign-in via `chrome.identity.launchWebAuthFlow` and the sign-in server |
| `src/sync/service.ts` | Background: one job queue, alarms, bookmark events, messages from the page |
| `src/sync/messages.ts` | Message types shared by page and background |
| `src/sync/store.ts` | `raindropAuth`, `raindropState`, `raindropStatus` in `chrome.storage.local` |
| `src/modules/raindrop.ts` | Page: More bar button, Raindrop menu, folder actions, two-answer dialog, status, pinned folders |
| `src/modules/render.ts`, `src/modules/interactions.ts` | The synced group at the root; drag between groups links or unlinks (`planRaindropDrop`) |
| `worker/` | Cloudflare Worker that keeps the Raindrop client secret |
| `tests/sync-engine.test.ts` | 22 scenarios against in-memory chrome.bookmarks and Raindrop |
| `scripts/probe-raindrop-api.mjs`, `scripts/verify-raindrop-live.mjs` | API probe and end-to-end run in Helium against a test account (token in `output/raindrop-test-token.txt`); `scripts/verify-raindrop-signin.mjs` checks the real sign-in |

The saved state keeps, per linked item, the last value seen on each side separately. Chrome and Raindrop both tidy values (Chrome adds a trailing slash to bare domains), so comparing each side only with its own last value prevents endless re-sends.

A download is all-or-nothing: `fetchAll()` throws on any failed page, so a partial download can never look like deleted bookmarks. Every collection is read even when its count says 0.

## Sign-in server

Raindrop's OAuth requires the client secret for the code exchange and for renewal, and documents no PKCE. The worker at `https://better-bookmarks-auth.abybeq.workers.dev` handles `/start`, `/callback`, `/token` and `/refresh`, and stores nothing. The extension's return address (`https://<id>.chromiumapp.org/`) is kept in a 10-minute cookie inside the sign-in window, so one worker serves both the unpacked and the Store extension ID.

Raindrop app settings: redirect URI `https://better-bookmarks-auth.abybeq.workers.dev/callback`. Worker settings: `RAINDROP_CLIENT_ID` (plain text), `RAINDROP_CLIENT_SECRET` (secret).

## Permissions

`alarms` and `identity` are added; neither shows an install warning, so updating does not disable the extension for current users. No host permission is needed: `api.raindrop.io` answers extension origins with CORS headers (checked 2026-12-04), and the worker does the same.

`scripts/sync-helium.mjs` stops updating `releases/helium-v3` when permissions change, so `npm run validate` ends with that message until the local installation is reviewed.

## Checked on a live test account

On 2026-12-04, with `scripts/probe-raindrop-api.mjs` and `scripts/verify-raindrop-live.mjs` (22 of 22 checks passed):

- Child collections are ordered by `sort`, smallest first, although the docs say "descending". New subcollections land last. Setting `sort: N` moves a collection to position N, and Raindrop renumbers the siblings from 0.
- Raindrop `order` on update works the same way: insert at the index after removal, 0 is first.
- New raindrops, single or batch, land first; a batch shows in reverse. Raindrops moved into a collection also land first. The engine re-reads the order after both.
- Moving a collection to the root with `parent: {"$id": null}` works.
- A title update keeps tags and notes. Raindrop stores links unchanged. A trashed raindrop leaves collection 0.
- The owner's access level is 4. Levels 1 and 2 are treated as read-only.
- A new account has no sidebar groups; root collections outside groups keep their `sort` order.

The real sign-in also works (`scripts/verify-raindrop-signin.mjs`, a person signs in to the test account): `launchWebAuthFlow` in Helium, the worker's cookie and `state` check, and the token exchange. Raindrop returns a refresh token and an access token valid for 14 days.

On 2026-12-05, with `scripts/probe-raindrop-changes.mjs`:

- Every bookmark change in a collection (add, rename, new link, note, reorder, move in or out, delete, restore from Trash) changes the collection's `lastAction`. Every change in the account, including deleting from Trash and renaming a collection, changes the user's `lastUpdate`. Changes in Unsorted change only the user's `lastUpdate`.
- `/raindrops/0` includes Unsorted and nested collections; sorting its items by `sort` (largest first) gives the same order as `/raindrops/{id}?sort=-sort`.
- `PUT /raindrops/0` with `ids` and `collection` moves them; `DELETE /raindrops/0` with `ids` sends them to Trash. A collection id in the path skips ids from other collections.

## Known limits

- Root folder order is local; Raindrop's sidebar group order is not changed.
- Push mode does not re-read Raindrop before sending a browser edit; a Raindrop edit to the same field made in the minute since the last sync is overwritten. The next full sync applies Raindrop-wins again for later changes.
- If the service worker stops between creating items and saving the state, those items can be created twice. State is saved every 20 writes, at most every 300 ms, so that is usually under 20 items and at most a few hundred during the first sync of a big account.
- One computer: browser bookmark sync from a second machine running the extension would create duplicates.
