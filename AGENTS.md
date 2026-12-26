# AGENTS.md

Small single-page apps, each a self-contained `index.html` (inline CSS and JS) in its own directory, with no build step and no dependencies. The root `index.html` lists the utilities (fridge, meds, smoking, temperature) and, under "For kids", links to `games/`. `games/` is the kids' index, in their theme (lavender, Fredoka, 2-column cards), linking to dance, coloring, mic and words with `../` URLs. It's installable on its own, and its footer links back to "All apps". Each game's title starts with a round back button (`.back`, a chevron) to `../games/`. A new kids' game goes on `games/`, a new utility on the root page.

| Dir | App | Storage |
|---|---|---|
| `smoking/` | Cigarettes per day, streaks, a month heatmap that always shows whole weeks (neighbouring months' days faded) and scrolls continuously between months | `localStorage['smoke.log.v1']`: `{"YYYY-MM-DD": count}` |
| `fridge/` | Items sorted by expiry, optional photos, a summary of gone-bad and expiring-in-2-days counts, and a collapsed history of the last 10 removed items (restore or delete for good) | `localStorage['fridge.items.v1']`: `[{id, name, photo, exp, added}]`. Photos are JPEG data URLs, so mind the ~5MB quota. `localStorage['fridge.history.v1']`: the same items plus `deleted` (timestamp), newest first, capped at 10. If saving it hits the quota, history drops its photos and keeps the entries |
| `meds/` | Medicines with days and times; today's doses ticked in one tap; a 7-day reverse timeline. Opens with marked sample data until "Start empty" or a medicine is added or edited | `localStorage['meds.v1']`: `{meds:[{id,name,days:[0-6],times:["HH:MM"],color}], log:{"YYYY-MM-DD":{"<id>@HH:MM":{at,name,color}}}, sample}`. Log entries keep the name and colour, so past days still show doses after the schedule changes. About 60 days of log are kept |
| `mic/` | MicroFUN: record up to 10 s from the microphone (or pick an audio file), then replay with pitch (−12 to +12 semitones) and speed (0.5× to 2×) changed independently. Opens with a synthesized sample tune. `fx()` renders each pitch/speed pair to a WAV blob, played at rate 1 and saved as is (cached, last 6 kept): pitch resamples the clip in an `OfflineAudioContext`, then `stretch()` (WSOLA: 30 ms Hann grains every 15 ms, each nudged up to 12 ms to the best-correlated spot) sets the length without changing pitch. The share button saves `<clip>-<preset>.wav`: the share sheet on touch devices, a download elsewhere, `claude.use("downloads")` in artifacts. Recordings have leading and trailing silence trimmed (`trimSilence()`: 10 ms RMS slices against the quietest 10% as the noise floor, 0.12 s padding, 10 ms fades; skipped if under 0.2 s would remain). Tap or drag the waveform to seek (arrow keys ±1 s). The microphone stream is kept for 2 minutes after a recording (`KEEP_MIC_MS`) so the next one doesn't re-prompt, with a "Mic on · Turn off" pill; it's released on Turn off, timeout, `visibilitychange` to hidden, `pagehide` or a track ending. Not available inside claude.ai artifacts, whose sandbox blocks the microphone | None |
| `dance/` | Beat Steps: arrows (up, right, down, left) and a square slide in from the right, land big and coloured in the middle exactly on a beat, then slide off left as small grey shapes. BPM (40–220, hold −/+ to repeat) and beats per step (1, 2, 4) set the period, `60/bpm × beatsPer`; the slide takes `min(0.22 s, 35%)` and the rest is time in the middle, shown top right. 4-beat count-in; positions come from `performance.now()` against `t0` (when step 0 lands), so there's no drift, and setting changes re-anchor `t0` to keep the track still. 👏 tap: 3+ taps set the BPM, and while playing each tap shifts `t0` to line the beat up with it. Steps are random (square 1 in 9, never three alike in a row). Screen wake lock while playing | `localStorage['steps.settings.v1']`: `{bpm, beatsPer}` |
| `words/` | Word Team: a word game. Home offers **Solo**, **Host** and **Join**. Each game is 10 rounds from one topic (`TOPICS`: fruits & veggies, animals, vehicles; `[word, emoji]` pairs): the word is shown and spoken (`say()`: `speechSynthesis` with an English voice picked on `voiceschanged`, 🔊 repeats, 🔇 and the error in the Prototype panel when speech fails), with four emoji buttons (the answer plus three from the topic). Host, Join, Solo and Start each speak a silent word first (`unlockSpeech()`), since later words arrive without a tap. **Solo** keeps the room in memory: a wrong pick turns red and its name is spoken, and the round moves on 1.8 s after the right one. **Team play:** the host gets a 4-letter code (no I, L, O); players join by code or a `#CODE` link with a name and an avatar, only while in the lobby. Only the host picks the topic, starts, skips, ends or removes players, and the host's phone is the referee: when every player is right it writes `won`, then the next round. Players see only fixed-width green and red counts. Every room change goes through `upd()`. Sync (`openStore()`): the artifact's `claude.use("db")` on claude.ai, otherwise none yet, so Host and Join are disabled with "Playing together is coming soon". `?tabs` swaps in `localStore()` (a db-shaped store in `localStorage` synced across tabs) for testing. Firebase is next; see `firebase/README.md`. The Prototype panel shows the sync, room, device and voice, and a debug log (`log()`, last 120 lines, Copy and Clear) | `localStorage['words.profile.v1']`: `{name, avatar}`. `sessionStorage['words.device.v1']`: a per-tab player id, and `['words.session.v1']`: `{code}`, to rejoin after a reload. `localStorage['words.localdb.v1']`: the `?tabs` test store |
| `temperature/` | Celsius ↔ Fahrenheit, with a vertical climate colour scale (-30 to 45 °C) marking the value | `localStorage['temp.last.v1']`: `{c}`, the last value in °C |
| `coloring/` | Type a name or upload a picture, color it in, add stickers | None. Pictures are saved as PNG downloads |

Never rename a storage key without migrating the data, or users lose it.

`smoking-log/` and `fridge-tracker/` are redirect stubs to the apps' current addresses, and are precached. Keep them: bookmarks and already-installed home-screen apps still use the old URLs, and on iOS reinstalling from a new URL starts with empty storage. Leave the same kind of stub whenever you move an app.

`firebase/` holds the one Firebase project's Realtime Database rules (each app under its own top-level key; only `words/` so far), their emulator tests (`npm test`, needs Java) and `README.md` with the console setup, web config and Word Team data model. It isn't part of the site and isn't precached. Change the rules only together with a test.

Plans for work not yet started live in `docs/`. `docs/fridge-notifications-plan.md` covers daily expiry notifications for Fridge: Firebase, Cloudflare and no-server options, plus open decisions. It isn't implemented yet, so read it before starting that work.

## Conventions
- **Relative URLs only.** The site must work at a domain root or under a sub-path such as `/apps/`.
- **No cross-origin requests.** Vendor anything external into `vendor/`, with its license. Fredoka lives in `vendor/fredoka/` (SIL OFL).
- **Wrap every storage read and write in try/catch,** and keep the page working when storage is unavailable.
- **Layout must hold from 320px wide.** Check phone widths.
- **Apps are often copied from claude.ai artifacts.** Copy them verbatim, then adapt anything that only works on claude.ai. For example, `window.claude.use("downloads")` needs a plain `<a download>` fallback, which the coloring book already has.

## PWA and offline
- **`sw.js`:** one service worker for the whole site, registered from each page with a relative URL (`./sw.js` from the root, `../sw.js` from an app).
  - Pages load network-first with a 1.5s timeout, then fall back to the cache. Other files load cache-first.
  - It only handles same-origin requests.
  - Offline, a URL without the trailing slash redirects to the slash form so relative links resolve.
- **Bump `CACHE_NAME` (`apps-v<PR number>`) in every PR that changes a precached file.** Otherwise users keep getting the old copy.
  - The index page's footer shows this number ("Apps v26"). It reads it from Cache Storage, falling back to parsing `CACHE_NAME` out of `sw.js` before the service worker has cached anything, so keep the `apps-v<n>` format.
- **`PRECACHE_PATHS`** must list, for each app: `<app>/`, `index.html`, `manifest.json`, and `icons/{icon.svg,icon-192.png,icon-512.png,apple-touch-icon.png}`, plus any bundled assets such as `coloring/images/*.png`. One failed URL fails the whole install.
- **Manifests:** the root and each app have their own `manifest.json`, so each app installs separately. Each manifest sets `id`, `start_url` and `scope` to `"./"` and lists the 512px PNG again as maskable.
- **Icons:** edit `icons/icon.svg`, keep the artwork inside the central ~60% so maskable crops don't cut it, then run `node tools/build-icons.js` (needs Playwright).
- **Head tags:** every page needs `theme-color`, the `mobile-web-app-capable` and `apple-mobile-web-app-*` metas, the manifest link, the SVG and PNG icons, `apple-touch-icon`, and the service worker registration script before `</body>`.
- **Adding an app:**
  1. Create the directory with `index.html`, `manifest.json` and `icons/`.
  2. Copy the head tags and registration script from an existing app.
  3. Add `<app>/icons` to `DIRS` in `tools/build-icons.js` and run it.
  4. Add the app's files to `PRECACHE_PATHS`, bump `CACHE_NAME`, and link the app from the root `index.html` (utilities) or `games/index.html` (kids' games). Both lists show each app's `icons/icon.svg` and are sorted a–z by name, so insert the new card in order.
- **iOS:** a home-screen app has its own storage, separate from Safari's. It's also exempt from Safari's 7-day data deletion.

## Coloring book specifics
- **Canvas layers:** `#bg` holds an uploaded picture in Photo view, `#paint` holds strokes and stickers, and `#outline` holds the letter outlines or a picture's lines. Off-screen, `mask` holds the filled letters (used for "stay inside" clipping) and `scratch` is a per-segment work area.
- **Name vs picture:** `state.lay` is `{lines, size}` for a name, or for a picture `{img, art, kind, view, fit, id, size}`. For a picture, `size` is the cover scale (`fit: "cover"`, fills the board, cropping) or the contain scale (`fit: "contain"`, whole picture shown). Both are centred.
  - The photo button (`#photoBtn`) opens `#gallery`, a dialog with the built-in coloring pages from `GALLERY` (files in `coloring/images/`) and an "Upload or take a photo" button that opens the device picker (`#photoInput`, `accept="image/*"`). Escape, the backdrop or × close it.
    - To add a gallery picture: put it in `coloring/images/` with a 1–2 letter file name (`tu.png` True, `tr.png` Trolls, `sp.jpg` Spidey, `pk.jpg` Pikachu, `bl.jpg` Bluey, `pp.jpg` Paw Patrol), add `{src, name}` to `GALLERY`, add it to `PRECACHE_PATHS` and bump `CACHE_NAME`.
  - `openPicture(src)` loads either kind of picture, downscaled to at most 2200px on its longest side, and calls `usePicture()`. That shows the photo at once (`view: "photo"`), clears the letters, paint and undo history, and calls `makeLines()`.
  - `setCanvases()` resizes the canvases and calls `drawLayers()`. `drawLayers()` redraws everything except the paint, so switching view or detail keeps the coloring.
  - "Draw it!" (`generate()`) goes back to a name. Saving flattens paper, picture, paint and outline.
  - **Picture to coloring page:** the inline worker (`#convWorkerSrc`, started from a blob URL) gets the picture as stored (up to 2200px). It classifies the picture and finds edges on a copy of at most 1000px, and returns a line alpha field. `kind` is one of:
    - `lineart`: little colour, few in-between greys, mostly paper after dividing out the lighting. Traced at full resolution: the paper estimate is upsampled, and each pixel fades from line to paper across a brightness band instead of a hard cut, keeping the drawing's own antialiasing. If more than 20% is ink, it's treated as a silhouette and only its outline is kept.
    - `flat`: in-between greys under 12% (cartoons). Drawn dark lines are kept, and colour edges are added only away from them.
    - `photo`: Canny-style edges. The Detail slider keeps 5–35% of the strongest ridges. The worker caches the edges per `id`, so moving the slider only re-thresholds.
  - **Antialiasing:** the worker's `soften()` blurs the line mask into a smooth field. Line drawings get one pass with `keepPeaks`, so 1–2px strokes and narrow gaps survive. The page draws the field scaled onto the board, then `sharpenLines()` applies a smoothstep around alpha 0.5. The result is crisp lines with about 1px of antialiasing at the board's own resolution, whatever the picture's scale.
  - Lines are drawn into `#outline` in the outline colour. Results for a stale `id` are dropped. `#picTools` sits inside `#board`, at its bottom-left. It holds the Lines/Photo toggle (two icon buttons: an outline picture and a coloured-in one), the fit toggle (`#fitBtn`, pressed = contain) and the Detail slider. The fit choice carries over to the next upload (`fitPref`). Toggling fit re-maps the paint from `state.src` like a resize, so cover → contain → cover is lossless.
  - `#loader` (spinning rainbow ring and message) covers the stage from file pick until the lines arrive, via `showLoader()` and `hideLoader()`. For Detail changes it shows only after 150ms. Errors and `generate()` hide it.
  - **See-through brush in Photo view:** brush strokes are drawn at full strength on `strokeLayer`. `blendStroke()` then redraws the paint as the pre-stroke undo snapshot plus that layer at `PHOTO_BRUSH_ALPHA` (0.66), so a stroke crossing itself stays one even 66%. Stickers, the eraser, Lines view and name mode are unaffected.
  - **Stay-inside on pictures:** `findRegions()` labels the closed shapes between the lines, thickening the lines by 2px to close gaps, and records each shape's bounding box. On pointerdown with the brush, `regionMask()` sets `mask` to the shape under the pointer grown by 4px, working only inside its bounding box. Starting on a line paints freely. Stay-inside is disabled in Photo view.
  - Clear on a picture works in two steps. While anything is painted (`hasPaint()`), it clears only the paint and stickers and keeps the picture. Once there's no paint, it removes the picture and goes back to the name. The picture is snapshotted into `state.restore`, and Undo with an empty undo stack restores it with its undo history, re-fitted to the current board. `generate()` and `usePicture()` drop the snapshot.
- **Toolbar:**
  - The top row holds brush sizes, eraser, stickers and the stay-inside toggle.
  - Below it, the palette and the undo/clear/save group share one row, centred vertically.
  - At 720px wide or less, the palette is two rows of six. At 480px or less, swatches and action buttons shrink so that row still fits. At 350px or less, gaps tighten too.
  - On landscape phones (`orientation: landscape` and `max-height: 500px`), the body becomes a grid with `#tools` set to `display: contents`. `#toolGroup` becomes a column on the left, and `.tool-row` (a 2-column palette over the actions) a column on the right. The sticker panel then anchors to `#toolGroup` and opens to its right.
- **Board resize:** when the stage's aspect ratio changes by more than 15% (for example, the phone rotates), `relayout()` re-fits the name or picture (keeping the current view, lines and fit from `state.lay`) and scales the paint and undo snapshots about the centre by the ratio of the old and new `lay.size`. Once painted, it keeps the same line breaks. It always re-maps from `state.src`, the last canvas the user drew on, so rotating back restores anything clipped and repeated rotations don't add blur. Any paint edit (`pushUndo`, `undo`, `generate`) resets `state.src`. View and detail changes don't, since they leave the paint alone.
- **Sticker panel:** in portrait it's anchored to `#tools` (`position: relative`) so it stays on screen. In landscape it anchors to `#toolGroup`.
- **Sticker button:** it cycles stickers every 4s until the sticker tool is active, then shows the chosen sticker.
- **Zoom is blocked on purpose:** gesture events, multi-touch moves, `dblclick` and ctrl+wheel are all cancelled, and `touch-action: manipulation` is set. Keyboard zoom still works.

## Testing
No test suite. Test with Playwright (`require('playwright')`, preinstalled Chromium):
1. Serve a symlink to the repo under a sub-path: `ln -s <repo> www/apps && cd www && python3 -m http.server`.
2. Load the site and wait for `navigator.serviceWorker.ready`, then call `context.setOffline(true)`.
3. Open every page, including URLs without the trailing slash, and check there are no console errors.
4. Check installability with the CDP command `Page.getInstallabilityErrors`.

## Workflow
- Work on a branch and open a PR.
- **Merge only when the user explicitly asks.**
