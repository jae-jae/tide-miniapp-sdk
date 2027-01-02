# Tide Mini Apps — Developer Guide for AI Agents

A Tide mini app is a packaged static website (`.tideapp` ZIP) running inside Tide's iOS 26 WebKit container. It has no backend of its own; it uses the injected global `tide` API to fetch declared HTTPS sites without CORS and play media in Tide's native enhanced player.

All commands below assume the working directory is the mini app bundle folder containing `SPEC.md`, `docs/`, `template/`, `examples/`, and `sdk/`. Read `SPEC.md` for the full contract and `template/` for a clean starting point.

## 1. Workflow

1. **Inspect the target site**: Fetch or open the site's main pages (home, list/category, search, detail, play/media) and record the exact URL patterns and DOM selectors or JSON endpoints. Verify media/API URLs respond cleanly.
2. **Start from the template** with the SDK:
   ```bash
   node sdk/bin/tideapp.mjs new my-app --id community.example.app --name "My App"
   ```
3. **Write `tideapp.json`**: Set `format: 1`, `id` (3–100 chars `a-z 0-9 . -` with at least one `.`), `name` (1–30 chars), `version` (`x.y.z`), `entry` (default `index.html`), `hosts` (domain names only—no scheme, path, port, `*`, or IP; max 20; `example.com` covers subdomains), `capabilities` (`"player"` if using `tide.player`, `"login"` if using `tide.login` or site login cookies, `"page"` if using `tide.embed`), `icon` (square PNG 180–1024 px), and `background` (`light` and `dark` hex). Keep unpacked package under 32 MB / 500 files (8 MB max per file).
4. **Put every text in `i18n.json`**: UI copy, error messages, and the app's name and description, which `tideapp.json` refers to as `"$name"` and `"$about"`. Read them with `tide.t('key')`. Make the user's language the `default` (for example `zh-Hans` for Chinese users) and add the languages the user asks for; one language is fine. What the site itself sends stays as it is.
5. **Build in layers**: Put all site URLs, mirrors, and DOM/JSON parsing into `site.js`. Keep UI, navigation stack, storage, and player orchestration in `app.js`, styles in `app.css`, markup in `index.html`.
6. **Run & visually inspect**:
   ```bash
   node sdk/bin/tideapp.mjs dev my-app --open                  # interactive preview (--port N, --dark)
   node sdk/bin/tideapp.mjs login my-app https://site.example/login   # open visible Chrome once for login or site check
   node sdk/bin/tideapp.mjs run my-app --steps my-app/steps.json --out /tmp/out [--dark] [--lang zh-Hans] [--size narrow]
   ```
   Look at every screenshot in the output folder (light and dark, and every language). Run it at least once with `--size narrow` (320 points: an iPhone set to larger text, or a small window on an iPad); `small`, `large` and `<width>x<height>` work too. The status bar and the safe area stay those of an iPhone without a home button in every size. Fix layout overlap, clipping, missing states, or contrast issues.
   If a site needs a login or human verification (`cf-mitigated: challenge`) during development, `tideapp run` (headless) cannot open a window and will fail with `verification` (or `tide.login` will return `false`). Ask the user to run `node sdk/bin/tideapp.mjs login my-app <url>` in a visible Chrome window once; the SDK keeps the cookies in `~/.tideapp/chrome` (`TIDEAPP_PROFILE` overrides it). Later `run` and `dev` sessions reuse a login. The pass of a human verification is not certain to work again: it expires, and many sites tie it to the browser that passed it, so they refuse `run`. `dev` then sends the requests from the Chrome window of the verification, which stays open until `dev` ends: leave it open. The message of the `verification` error says which case it is; if the site keeps refusing, test with mock data or on the phone (step 8). `dev` prints a line each time a check waits for the user: tell them to go to the Chrome window. If `login` says that Chrome runs without a window, stop the command it names first. Steps can pass although no data came: look at `N fetch call(s) returned verification` in the summary of `run` (`verificationCalls` in `report.json`).
   **A plain 403**: when a site answers `tide.fetch` with 403 or 503 and `server: cloudflare` but without `cf-mitigated`, it may refuse only the simulator: Node's connections are not those of the phone. `run` says so and counts them (`blockedCalls` in `report.json`); the mini app gets the 403 as it is. On a Mac, add `--net system` to `run` or `dev`: `tide.fetch` then goes through the network of macOS, which is also what Tide uses on the phone. Everything else stays the same (hosts, redirects, cookies, limits), and `tide.image`, `tide.file` and videos still go through Node. If it is 403 there too, or you have no Mac, try the phone (step 8). Do not build a proxy or imitate a browser, and do not change a mini app that works on the phone.
   **Mock data**: for states the real site does not show on demand (an account with content, an empty list, a check for humans, a 429, an error), write a small server and give it to `run` or `dev`: `--map site.example=http://127.0.0.1:4000`. `docs/MOCK.md` has a complete one and the rules. It uses an empty profile of its own, never the user's logins. In `dev`, `<img>` still loads from the real site, except pictures of `tide.image`; `tide.file` is mapped. A run with `--map` says nothing about the real site (its summary says `with mock data`): also run without it, and tell the user which of the two you did.
7. **Validate & package**:
   ```bash
   node sdk/bin/tideapp.mjs check my-app [--json]
   node sdk/bin/tideapp.mjs pack my-app -o my-app.tideapp
   ```
   `pack` leaves out `AGENTS.md`, `CLAUDE.md`, `README.md` and `steps.json` at the top of the folder.
8. **Try it on the phone** when the user gives you a dev mode address (`http://192.168.…:8787/…`; they turn it on in Tide: `More → Mini Apps → Dev Mode` → `Copy for AI`):
   ```bash
   node sdk/bin/tideapp.mjs push my-app --to <address> [--log 10]   # check, pack, install, open, print its log for a few seconds
   node sdk/bin/tideapp.mjs push my-app --to <address> --watch      # again after every change, until stopped: run it in the background
   node sdk/bin/tideapp.mjs shot --to <address> -o phone.png        # what the phone shows
   ```
   The first push (and one that asks for more sites or capabilities) waits up to 100 seconds for the user to agree on the phone: tell them before you run it. The log has all `console` output, uncaught errors and failed `tide.*` calls; `[check]` lines tell how a site's check for a person went (requests that share one check name the same number). Get everything right in the simulator first; the phone shows what only WebKit does. Dev mode works while Tide is open on the phone. Keep the address out of files and commits.
9. **Hand off**: Tell the user the `.tideapp` file path and how to import it on iPhone/iPad (`More → Mini Apps → Import from Files`, or share/open the file in Tide).
10. **Several mini apps, or automatic updates**: build a subscription, which the user adds once with a link (`More → Mini Apps → Add Subscription Link`):
   ```bash
   node sdk/bin/tideapp.mjs feed app-one app-two --name "My Mini Apps" -o site
   node sdk/bin/tideapp.mjs feed app-one app-two --name "My Mini Apps" -o site --keep-existing
   ```
   It writes one versioned package per app and `apps.json`; the whole folder goes to any https host (plain http works on a trusted home network, for example `python3 -m http.server` in that folder; Tide warns once when adding it, and updates it like an https one), and the link is the address of `apps.json`. Name every app each time you run it, raise `version` in `tideapp.json` for every change, and keep `id` the same. Pass `--keep-existing` when rebuilding a multi-app subscription after updating only some apps: unchanged same-version `<id>-<version>.tideapp` archives are kept as-is without repacking, while still warning if a kept app's source files differ from the existing package. Upload only where the user asked you to: anyone with the link can download the files. The format is in `SPEC.md`, "Subscription".
11. **Public sharing on GitHub (only if asked)**: Only when the user plans to publish a mini app or subscription publicly on GitHub for others, remind them to add the `tide-miniapp` topic to the repository—if they already have a public repo and `gh` CLI is installed, ask whether to run `gh repo edit --add-topic tide-miniapp`. Suggest putting the `apps.json` subscription link or a `.tideapp` download link in the repository README so other Tide users can find and install it via https://github.com/topics/tide-miniapp. Never suggest publishing—or push—mini apps meant for personal use, internal networks, or containing private information to a public repository.

### `steps.json` format for `tideapp run`
Write a JSON array (or `{ "steps": [...] }`) to test flows automatically in headless Chrome:
- `tap`: `{ "tap": ".card" }` or `{ "tap": { "text": "Save" } }`
- `type`: `{ "type": { "selector": "input[type=search]", "text": "safe area" } }` or `{ "type": "safe area", "selector": "input[type=search]" }`
- `press`: `{ "press": "Enter" }`
- `scroll`: `{ "scroll": { "selector": ".page", "y": 400 } }`
- A loading skeleton must not match the selector a step waits for, or the screenshot shows the skeleton. The template marks skeletons with `ghost`: wait for `.card:not(.ghost)`.
- `wait`: `{ "wait": 500 }`, `{ "wait": ".detail" }`, `{ "wait": { "selector": ".detail" } }`, or `{ "wait": { "player": "playing" } }`
- `screenshot`: `{ "screenshot": "01-home.png" }`
- `eval`: `{ "eval": "localStorage.getItem('saved')" }`
- `expect`: `{ "expect": { "selector": ".card", "countMin": 1 } }`, `{ "expect": { "text": "Saved" } }`, or `{ "expect": "window.ready === true" }` (retried for 5 s)
- `player`: `{ "player": "next" }` (`play`, `next`, `close`, `mute`)
- `resume`: `{ "resume": { "away": 600000 } }` (fires `tide.app.onresume` with `away` in milliseconds)
- `login`: `{ "login": true }` (what the next `tide.login` answers; it is `false` without this step)
- `page`: `{ "page": "close" }` (the user closes the page of `tide.openPage`). Open it with a real `tap` step. The site is never opened: a plain screen stands for it, and `simulatedPages` in `report.json` counts them. Say so when you report a test.
- `embed`: `{ "embed": "tap" }` (a tap in the content of `tide.embed`, in the middle or at `"x"` and `"y"` from 0 to 1), `{ "embed": { "url": "https://site.example/2" } }` (the page went there by itself), `{ "embed": { "state": "page" } }` or `"failed"`, `{ "embed": { "overlay": true } }` or `false`. The site is never opened here either (`simulatedEmbeds`).
- `translation`: `{ "translation": { "missing": ["ja"] } }` (languages that are not on the phone from now on; `[]` for none, as at the start), `{ "translation": { "prepare": false } }` (the user says no to the next `tide.prepareTranslation`; without it the language is there afterwards). Translations are only marked, `[zh-Hans] こんにちは`, never real (`simulatedTranslations`).
- `saveImage`: `{ "saveImage": true }` or `{ "saveImage": false }` (whether the next `tide.saveImage` is allowed to write to Photos; default `true`). Downloads and host/content-type rules are verified against the site or `--map`, then writing to Photos is simulated (`simulatedSavedImages` in `report.json`).
- `when`: optional condition on any step to run it only for matching runs — `{ "when": { "lang": "zh-Hans" }, "expect": { "text": "下载语言包" } }`. Supports `lang` (case-insensitive BCP-47 exact or prefix match such as `"zh"`), `theme` (`"light"` or `"dark"`), and `size` (named size or `<width>x<height>`); each accepts a string or non-empty string array, combined with AND across keys. Unmatched steps are recorded with `skipped: true` and do not fail the run; `tideapp check` validates `steps.json` and `when`.

`report.json` in the output folder lists the steps with their durations (and `skipped`/`reason` when filtered by `when`), `tide` calls, `images` loading summary (`total`, `loaded`, `pending`, `failed`, and sanitized `failures` with host/path only), player events, the player's requests for video (`media`: status and time) and errors. Look there first when a video does not start or thumbnails stay blank.

## 2. `tide` API Reference

Every method except `tide.t` and `tide.image` returns a `Promise` and rejects with `Error` having `.code`: `bad_request`, `denied`, `verification`, `network`, `timeout`, `too_large`, `cancelled`, `limit`, `internal`.

```js
// Runtime info (do not branch logic on platform except for diagnostics)
tide.version;  // 11
tide.platform; // 'ios' | 'simulator'

// Cross-origin HTTPS (port 443 only, max 8 MB, redirects only to declared hosts)
const res = await tide.fetch('https://api.example.com/items?p=1', {
  method: 'GET', // GET, POST, HEAD, PUT, PATCH, DELETE
  headers: { 'accept': 'application/json' }, // only accept, accept-language, content-type, cache-control, if-modified-since, if-none-match, x-requested-with
  timeout: 15000, // ms, default 45000, max 120000
  // credentials: 'include', // with "login" capability: 'include' (default) or 'omit'
  // responseType: 'base64', // returns res.base64 instead of res.text
});
// 404/500 resolve normally! Always check status:
if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
const data = JSON.parse(res.text); // res.headers has lower-case keys (set-cookie is stripped)

// Open an http(s) page in a normal browser tab (leaves the mini app). Only in the handler of a tap.
await tide.openURL('https://example.com/article');
```

### `tide.image`
Plain `<img>` tags send no `Referer` (`Referrer-Policy: no-referrer`). Only use `tide.image` when a site requires its own `Referer` (an empty `Referer` also answers 403): many galleries and comic sites only give pictures to their own pages.
Test it on the computer: `curl -sI <picture>` against `curl -sI -e https://www.site.example/ <picture>`.
```js
// At once, no await. Declare the site of the pictures and the site of the referer in "hosts".
img.src = tide.image('https://img.site.example/1.jpg', { referer: 'https://www.site.example/works/1' });
img.addEventListener('error', () => img.classList.add('failed')); // the log says why, such as "img.site.example answered 403"
```
- **Older Tide**: the function may be missing. Check `typeof tide.image === 'function'` once, and show a placeholder and a hint to update Tide otherwise.
- Pictures any page may show keep their own address in `<img src>`: nothing has to be declared for them.
- Use `loading="lazy"` and small previews in lists: 6 pictures load at once per mini app. Do not fetch pictures as base64.
- Not for SVG, for more than 20 MB, or for pictures that need a login (those: `tide.fetch` with `responseType: 'base64'`).
- It does not open a check for humans. If the site has one, a `tide.fetch` to the picture's site shows it; load the picture again afterwards. When a site refuses the simulator even after its check, its pictures only come on the phone.

### `tide.file`
Use it for files, not pictures, that a site only gives to its own pages (`Referer`), and for files over the 8 MB of `tide.fetch`: for example an animation that comes as a ZIP of frames.
It returns the standard `Response` of `fetch`, with progress and cancelling. The loop for the progress is in `SPEC.md`; without one it is short:
```js
// Declare the site of the file and the site of the referer in "hosts".
const stop = new AbortController();              // stop.abort() when the user leaves the screen
const file = await tide.file('https://img.site.example/1.zip', { referer: 'https://www.site.example/works/1', signal: stop.signal });
if (file.status !== 200) throw new Error(`HTTP ${file.status}`);
const frames = unzipStored(await file.arrayBuffer());
frames[0] && (img.src = URL.createObjectURL(new Blob([frames[0].bytes], { type: 'image/jpeg' })));   // revokeObjectURL when done

// ZIPs of pictures are usually stored, not packed (method 0): the bytes are there as they are. Read the list at the end of the file, not the headers in between.
function unzipStored(buffer) {
  const view = new DataView(buffer), name = new TextDecoder(), files = [];
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Not a ZIP');
  for (let i = view.getUint16(end + 10, true), at = view.getUint32(end + 16, true); i > 0; i--) {
    if (view.getUint16(at + 10, true) !== 0) throw new Error('Packed: use DecompressionStream("deflate-raw")');
    const size = view.getUint32(at + 20, true), length = view.getUint16(at + 28, true), start = view.getUint32(at + 42, true);
    const from = start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true);
    files.push({ name: name.decode(new Uint8Array(buffer, at + 46, length)), bytes: new Uint8Array(buffer, from, size) });
    at += 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return files;
}
```
- **Older Tide**: check `typeof tide.file === 'function'`, and fall back to something smaller, such as a still picture, with a hint to update Tide.
- Show the progress and a way to cancel: a few MB can take 10 seconds and more. Abort when the user moves on, or the file goes on loading and the next ones wait: 2 at once.
- `err.code === 'verification'`: call `tide.fetch` for the site of the file, then ask again. After `abort()`, check `signal.aborted` before you show an error.
- Limits: 50 MB, no login, no upload. For text and JSON use `tide.fetch`.

### `tide.saveImage`
Saves a high-resolution image directly to the user's Photos library (for example wallpapers or original illustrations). Needs no capability.
```js
saveButton.addEventListener('click', async () => {
  if (typeof tide.saveImage !== 'function') {
    await tide.openPage(item.fullUrl); // fallback on older Tide (< 11)
    return;
  }
  try {
    await tide.saveImage(item.fullUrl); // or { referer: 'https://www.site.example/artworks/1' }
    toast(tide.t('savedToPhotos'));
  } catch (err) {
    if (err.code === 'verification') toast(tide.t('retryAfterVerify'));
    else if (err.code !== 'limit') toast(err.message);
  }
});
```
- Call it right after a tap (`denied` otherwise), one tap per call, one save at a time (`limit`).
- `url`, optional `referer`, and every redirect (up to 10) must be HTTPS on port 443 on sites declared in `hosts`. `credentials: 'omit'` (never sends login cookies; only passed challenge cookies).
- Images only (`image/*`, never SVG/`+xml`), up to 50 MB (`too_large`). Non-200 status rejects with `network`; Photos permission denial rejects with `denied`.
- **Older Tide**: check `typeof tide.saveImage === 'function'` (since `11`) and fall back to `tide.openPage(url)` (or `tide.openURL(url)`). No capability is needed, so older Tide builds still install the package cleanly.

### Covers in pieces, encoded or scrambled
Some sites send the covers of a list as parts of a file (`cover.b_0`, `cover.b_1`), encoded, or with the tiles mixed up, and their script makes a `blob:` picture of them. That address means nothing outside the site's page, and there is
only one `tide.embed` at a time, so the cards need pictures of your own.

1. **Look for an ordinary cover first**: `og:image` or JSON-LD of the detail page, the feed, the search suggestions, the mobile site, another size of the same picture. Often only the large ones are scrambled.
2. **Find out what the site does**, with one cover in the browser: which requests, in which order, what happens to the bytes, where a key or the order of the tiles comes from (often the JSON of the list). Write that again as a small
   function in `site.js`. The site's own script cannot run in a mini app.
3. **Choose the call** by what the server sends:

| The server sends | Use |
|---|---|
| a real picture (`content-type: image/…`) with its tiles mixed up | `tide.image` into an `Image`, `await img.decode()`, then draw it. A canvas can read it, 6 load at once |
| parts or encoded bytes, and wants a `Referer` | `tide.file`: 2 at once |
| parts or encoded bytes, and any page may ask | `tide.fetch` with `responseType: 'base64'`, up to 8 MB. Tide does not limit how many run at once, so you have to: 4 to 6. They cannot be cancelled |

This loads only covers on or near the screen, a few at a time, and stops when they scroll away:
```js
const AT_ONCE = 2;                                 // covers, not parts: tide.file loads 2 parts at once anyway
const WIDTH = 360;
const jobs = new Map();                            // <img> → its job, as long as it is on the screen or close to it
const paper = document.createElement('canvas');    // one for all: WebKit gives a page little memory for canvases
let running = 0;

const near = new IntersectionObserver(entries => {
  for (const { target: img, isIntersecting } of entries) {
    if (isIntersecting) { if (!jobs.has(img)) jobs.set(img, { stop: new AbortController() }); }
    else { jobs.get(img)?.stop.abort(); jobs.delete(img); }      // scrolled away or removed
  }
  next();
}, { rootMargin: '300px 0px' });

function showCover(img, item) { img.item = item; near.observe(img); }

function next() {
  for (const [img, job] of jobs) {
    if (running >= AT_ONCE) return;
    if (job.started) continue;
    job.started = true;
    running++;
    const { signal } = job.stop;
    cover(img.item, signal)
      .then(src => { if (!signal.aborted) img.src = src; }, () => { if (!signal.aborted) img.classList.add('failed'); })
      .finally(() => {
        running--;
        if (!signal.aborted) { near.unobserve(img); jobs.delete(img); }
        next();
      });
  }
}

async function cover(item, signal) {
  const key = `cover:1:${item.id}`;                // another number when the way to join them changes
  const kept = await tide.cache.get(key).catch(() => null);
  if (kept) return kept.value;
  const parts = await Promise.all(Site.coverParts(item).map(async url => {
    const file = await tide.file(url, { referer: Site.home, signal });
    if (file.status !== 200) throw new Error(`HTTP ${file.status}`);
    return file.arrayBuffer();
  }));
  const bytes = await Site.joinCover(item, parts);               // yours: put in order, decode
  const picture = await createImageBitmap(new Blob([bytes]));    // rejects if the result is no picture
  const scale = Math.min(1, WIDTH / picture.width), at = n => Math.round(n * scale);
  paper.width = at(picture.width);
  paper.height = at(picture.height);
  const g = paper.getContext('2d');
  for (const { from, to, size: [w, h] } of Site.coverTiles(item, picture)) {      // one tile if nothing is scrambled
    const [x, y] = to.map(at);
    g.drawImage(picture, ...from, w, h, x, y, at(to[0] + w) - x, at(to[1] + h) - y);   // whole pixels: no seams
  }
  picture.close();
  const src = paper.toDataURL('image/jpeg', .8);                 // nothing to revoke, and it can be kept
  tide.cache.set(key, src).catch(() => {});
  return src;
}
```
```js
// site.js: what differs from site to site. An example with AES-CBC and no tiles:
async joinCover(item, parts) {
  const key = await crypto.subtle.importKey('raw', item.key, 'AES-CBC', false, ['decrypt']);
  return crypto.subtle.decrypt({ name: 'AES-CBC', iv: item.iv }, key, await new Blob(parts).arrayBuffer());
},
coverTiles: (item, picture) => [{ from: [0, 0], to: [0, 0], size: [picture.width, picture.height] }],
```
- **Draw the list at once** with titles and placeholders of a fixed `aspect-ratio`, then call `showCover` for each card. A cover that fails keeps its placeholder; it must not hold up the others or the list.
- **Keep the small result, not the parts.** 360 pixels wide are about 20 to 60 KB as a `data:` address. `tide.cache` holds 20 MB for everything, and the oldest values go first: with many hundred covers use IndexedDB, which also stores a `Blob`.
- **With `blob:` addresses** (`canvas.toBlob`, `URL.createObjectURL`), for example for large pictures: call `URL.revokeObjectURL` in the `load` and `error` events of the `<img>`, or every redraw of the list keeps another copy in memory. Never save such an address.
- **Memory**: one canvas for all covers, `close()` for every `ImageBitmap`, and nothing at full size. Ask for `image/jpeg`: WebKit cannot write WebP and silently gives a much larger PNG.
- **Decoding**: `crypto.subtle` has AES in CBC, CTR and GCM, but not ECB; `DecompressionStream` unpacks `gzip`, `deflate` and `deflate-raw`. Anything else has to be in the package.
- **Test with `--map`** and a few saved parts, one of them missing. In the simulator covers start to load at the edge of the screen, on the phone 300 points before it.
- **Change to the site's own page** when the way to join them changes with every visit, needs the site's own script or WebAssembly, or costs too much for a list: `tide.embed` with the site's whole list as `content` (one view, not one for each
  card), or your own list with titles only and `tide.embed` for the reader. What the site shows only after a login or a purchase stays as it is there (section 6).

### `tide.t` and `i18n.json`
`i18n.json` sits next to `tideapp.json`, with one flat list of texts per language. `default` holds every text and fills the gaps of the others:
```json
{
  "default": "en",
  "strings": {
    "en":      { "name": "Reader", "about": "Read anywhere", "count": "{n} articles" },
    "zh-Hans": { "name": "阅读器", "about": "随时随地阅读", "count": "{n} 篇文章" }
  }
}
```
```js
tide.t('count', { n: 12 });  // '12 articles' or '12 篇文章', at once: no await
tide.locale;                 // 'zh-Hans', 'en', …: new Date().toLocaleDateString(tide.locale)
document.documentElement.lang = tide.locale;
```
- Write keys as literals, `tide.t('error.load')`: `tideapp check` then finds the ones that do not exist. It also lists what is not translated yet.
- The text is plain: `esc(tide.t('title'))` in HTML. Never join pieces of sentences; use one text with `{placeholders}`.
- There are no plural rules, groups or lists. For "1 film" and "2 films" use two keys.
- Compare and store ids, never translated words: a category is `'design'`, its label `tide.t('category.design')`.
- Do not use `navigator.language`: it may differ from the language Tide is shown in.
- Look at every language: `tideapp run … --lang zh-Hans` and `--lang en`; `tideapp dev` has a language menu.

### `tide.translate` and `tide.prepareTranslation`
Translates titles and texts of a site into the user's language, on the device. No capability, no key, no server.
```js
async function translated(items) {
  if (typeof tide.translate !== 'function') return items;                         // an older Tide: show the original
  const results = await tide.translate(items.map(item => item.title), { from: ['ja', 'en', 'zh-Hant'] }).catch(() => null);
  if (!results) return items;
  askButton.hidden = !results.some(result => result.status === 'missing');
  askButton.dataset.from = results.find(result => result.status === 'missing')?.from ?? '';
  return items.map((item, i) => ({ ...item, shown: results[i].text }));           // the original where there is no translation
}
askButton.addEventListener('click', async () => {
  const ready = await tide.prepareTranslation({ from: askButton.dataset.from }).catch(() => false);   // the system asks the user
  if (ready) redraw();
});
```
- **Draw the original first**, then put the translations in: it can take seconds. Keep them in `tide.cache` with the language in the key, and do not ask again for what you have.
- **One call for a screen**, not one for each title: at most 200 texts, 5,000 characters each, 50,000 in all. Calls wait for each other.
- **Always give `from`** with the languages the site really has, the most frequent one first. Short titles cannot be told apart otherwise. Leave `ja` out for a site without Japanese: 東京 is then certainly Chinese.
- `missing` is no error: show the original and one button, "Download Japanese for translation". Call `prepareTranslation` first in its tap handler, never by itself. `false` means not now: keep the button and do not ask again on your own. Several languages need a tap each.
- **Traditional to simplified Chinese only changes the characters** (資訊 → 资讯, not 信息), needs no download and is there at once. Say nothing of "translation" for it.
- Let the user see the original, for example with a switch or below the translation. Search and links use the original, never the translated text.
- The simulator does not translate. Whether translations read well, and the download dialog, can only be seen on the phone: say so when you could not look.

### Showing a site's own page: which call
| You want | Use |
|---|---|
| a list, a text or pictures you can get as data | `tide.fetch`, `tide.image`: your own screen is always the better one |
| a list whose covers come in pieces, encoded or scrambled | your own list, and put the covers together: see "Covers in pieces" above |
| only the main part of a page inside your screen, because it cannot be rebuilt (comic pages the site scrambles, a chart, a reader) | `tide.embed` |
| a whole page, and back to the same place of the mini app (an article, a form, any link) | `tide.openPage` |
| a whole page in the browser, to keep | `tide.openURL` |

### `tide.openPage`
Any http(s) page over the mini app, just as in the browser, with the user's logins. No capability and no `hosts` needed.
```js
row.addEventListener('click', async () => {
  try {
    await tide.openPage(row.dataset.url);                // resolves when the user has closed it
    markRead(row.dataset.id);
  } catch (err) {
    if (err.code !== 'limit') toast(err.message);        // 'limit': one is open already, for example after two quick taps
  }
});
```
- Call it first in the handler of a tap. Without a tap just before (in a timer, at the start, after a slow `fetch`) it rejects with `denied`.
- You get nothing back from the page: no address, title or content.
- **Older Tide**: `if (!tide.openPage || tide.version < 7) return tide.openURL(url);`

### `tide.embed` (requires `"capabilities": ["page"]`)
The main part of a site's page inside your own screen, without the rest of the page: for example a comic whose pictures only the site's own script can put together. Read `SPEC.md`, "`tide.embed`", before you use it.
```html
<section id="reader" hidden>
  <header>…</header>
  <div id="stage"><p id="wait">Loading…</p></div>        <!-- the content lies over this element -->
  <footer>…</footer>
</section>
<style>#reader { position: fixed; inset: 0; display: flex; flex-direction: column } #stage { flex: 1; min-height: 0 } #reader[hidden] { display: none }</style>
```
```js
let view;
async function read(chapter) {
  reader.hidden = false;
  title.textContent = chapter.title;
  if (view) return view.load(chapter.url);
  view = await tide.embed(chapter.url, { into: '#stage', content: '#viewer', background: '#111' });
  view.onchange = ({ state, url }) => { wait.hidden = state !== 'loading'; markWhere(url); };
  view.ontap = ({ x }) => { if (x > .3 && x < .7) reader.classList.toggle('bare'); };     // the edges turn the page in many viewers
}
function leave() { view?.close(); view = null; reader.hidden = true; }
```
- **Finding `content`**: open the page with the width of a phone and the user agent of an iPhone, and take the smallest element that holds everything the reader needs, also its own page buttons. Prefer an `id` or a class that names its purpose over generated classes. Look at two or three chapters, and at one that is locked. Take what overlaps it away with `hide`.
- **Too low on the phone?** Some sites give the viewer a height of their own (`height: 500px`) until the user taps their "enlarge". Name that part in `fill`, and it takes all the height the rest of `content` leaves; the site's own
  buttons for enlarging then do nothing, so take them away with `hide`.
- **Locked pages**: look where the site puts its login and its offer to buy. A dialog is often outside `content`, so it would not be seen, and the content behind it is no use. Name the dialog, or a class that only locked pages have, in
  `whole`: Tide shows the whole page as soon as the site shows it.
- **Menus or sheets outside `content`**: name them in `overlay` (such as a player's settings menu or bottom sheet). While the site shows one, Tide keeps the rest of the page hidden and temporarily expands the view over the mini app
  instead of switching to the whole-page bar. `view.overlay` is `true` meanwhile and `ontap` is not called. `whole` takes precedence over `overlay`.
- **`ontap`**: try first whether the site turns the page in the middle too. If it does, do not switch bars with a tap.
- **Nothing of yours can lie over it.** Bars take room from the element (a flex column does it by itself); for a sheet or dialog set `visibility: hidden` on the element meanwhile. Do not put the element in a scrolling page.
- Give it the background of the site's viewer, and the element and bars the same: then the seam cannot be seen.
- Do not build your own login or error screen for it: in the states `page` and `failed` Tide shows the site's page or the reason itself.
- You cannot read anything from the page. Lists and titles come from `tide.fetch`.
- **Older Tide**: `if (!tide.embed) return tide.openURL(url);`. A Tide older than `6` refuses to install a package with `page`.
- The simulator shows a striped area instead of the site. **Whether `content` is right can only be seen on the phone**: push the mini app (dev mode) and look at a `shot`, and say so when you could not.

### `tide.login` (requires `"capabilities": ["login"]`)
- **Never ask for passwords or credentials inside the mini app.** Always call `tide.login(url, { until? })` from a button when a site response shows the user is not logged in.
- **How to check login status:** Ask the site (for example fetch `/me` or parse the page header for a username/account indicator). Never assume `tide.login(...) === true` means the user is logged in—re-fetch the site afterwards and trust only its response.
- **Verification (`cf-mitigated: challenge`):** Tide automatically shows a verification page to the user when a site challenges a request (except in headless `tideapp run`). If the user closes it (`code === 'verification'`), show a clear message and a **Retry** button.
- Images loaded via `<img>` carry no cookies; for authenticated images, fetch with `responseType: 'base64'` and render a `data:` URL.

```js
// Opens the site's login page over the mini app (or visible Chrome in simulator)
const ok = await tide.login('https://site.example/login', {
  until: 'https://site.example/me', // optional: auto-closes when arriving here
});
if (ok) {
  const me = await Site.currentUser(); // ask the site again to confirm
  if (me) renderAccount(me);
}
```

### `tide.cache`
Use `tide.cache` for **disposable fetched data** (home lists, detail pages, search results) so a second visit draws at once and refreshes quietly. Use `localStorage` or IndexedDB for **user state that must not be lost** (bookmarks, settings, watch progress).
- Limits: 1–200 char key, 2 MB per entry (`too_large`), 20 MB total per mini app (oldest entries evicted first). User or OS may clear it at any time.
- **Key naming:** Keep keys stable and deterministic (e.g. `feed:${kind}`, `detail:${id}`). With `login`, include the user's id or handle in account-specific keys (e.g. `feed:${userId}:${kind}`) so accounts never see each other's cached pages.
- **Quiet refresh:** `cache.show` calls `render` with `{ cached: true, savedAt }`, then loads and calls `render` again only if the value changed (or with `{ cached: true, savedAt, error }` if loading failed). Before redrawing on the second call, check that the page is still the one on screen and preserve `scrollTop`.

```js
await tide.cache.show('home:all', () => Site.list(), (items, info) => {
  if (!isBrowseOnScreen()) return;
  if (info.error) { toast(info.error.message); return; }
  const y = box.scrollTop;
  drawList(items);
  box.scrollTop = y;
}, { fresh: 30_000 });
```

### `tide.app.onresume`
Called when the user returns to a mini app kept in memory (up to ~10 minutes). Refresh quietly only if `away` is long enough for content to have changed.

```js
tide.app.onresume = ({ away }) => {
  if (away > 3 * 60 * 1000 && isHomeOnScreen()) {
    loadHome({ quiet: true });
  }
};
```

### `tide.player` (requires `"capabilities": ["player"]`)
```js
tide.player.onchange = ({ state, index, position, duration, message }) => {
  // state: 'loading' | 'playing' | 'paused' | 'ended' | 'failed' | 'closed'
  // position & duration (seconds) are present except in 'loading' and 'failed'.
  if (duration > 0 && position > 1) saveProgress(index, position, duration);
  if (state === 'failed') showToast(message);
};

await tide.player.open({
  title: 'Series Title',
  episodes: [{ title: 'Ep 1' }, { title: 'Ep 2' }],
  index: 0,
  position: 0, // resume seconds
  audio: false, // set true for podcasts/audio to show the compact audio bar immediately
  source: async idx => {
    // Called on demand and prefetched for next episode. Always return a fresh URL/embed.
    // Video/embed addresses need not be in hosts; http and https are both allowed.
    return { url: 'https://cdn.example.com/ep1.mp4', referer: 'https://site.example/watch/1' };
    // Or for embedded web players (Tide resolves video out of sight):
    // return { embed: 'https://player.example/?v=1', referer: 'https://site.example/watch/1' };
  },
});
if (typeof tide.player.seek === 'function') await tide.player.seek(120); // jump to chapter without reopening
await tide.player.go(1);
await tide.player.close();
```
- Set `audio: true` for audio-only/podcast streams so Tide opens directly in the compact audio bar (freeing screen space below); Tide also collapses automatically when media has no video track.
- `tide.player.seek(position)` (since `tide.version` `11`) jumps to `position` seconds in the active player without rebuilding playback, cancels any next-episode countdown, and emits an updated `onchange` event. Check `typeof tide.player.seek === 'function'` on older Tide.

## 3. Phone Screen Design Guide

- **Capsule & safe areas**: Tide renders a floating menu/close capsule in the top-right corner (`--tide-capsule-width`, `--tide-capsule-height` on `<html>`). Add `padding-right: var(--tide-capsule-width, 108px)` on top headers (the width already includes the margin), or keep top-right empty. Set `viewport-fit=cover` in `<meta name="viewport">` and pad fixed bottom bars/scroll views with `env(safe-area-inset-bottom)`. The page already starts below the status bar and shifts below a docked player.
- **Touch targets**: Every button, chip, tab item, back button, and row must be at least `44px × 44px` (or `min-height: 44px`) with clear spacing.
- **Light & dark mode**: Declare `<meta name="color-scheme" content="light dark">` and `background: { light, dark }` in `tideapp.json`. Define CSS tokens (`--bg`, `--card`, `--text`, `--dim`, `--line`, `--fill`, `--tint`) and override in `@media (prefers-color-scheme: dark)`. When a screen has a colour of its own at the top, set `<meta name="theme-color">` to it (from script too): the status bar follows.
- **All four states**: Always implement **loading** (skeleton matching final layout), **empty** (helpful message + action), **error** (human-readable reason + **Retry** button), and **loaded**.
- **No layout jumps**: Give images/posters a fixed `aspect-ratio`, fade images in when they load (`load` and `error` of an `<img>` do not bubble: with one listener for all, use `document.addEventListener('load', …, true)`), and keep header/bar heights fixed so content does not shift as data arrives.
- **Touch feedback & reduced motion**: Disable callouts (`-webkit-touch-callout: none; user-select: none` except inputs), add `:active { opacity: .6 }` (or scale) on tappable elements, and disable slide transitions under `@media (prefers-reduced-motion: reduce)`.
- **Back gesture**: Use `history.pushState({ depth }, '')` when pushing a detail/search page and listen to `popstate` to pop views cleanly. Tide's native left-edge swipe triggers `history.back()`, so pushed pages animate back smoothly and tab scroll positions stay intact.

## 4. Robust Scraping Rules

- **Isolate site logic in `site.js`**: Everything that knows URLs, DOM selectors, or JSON schemas lives in `site.js` so a site redesign only touches one file.
- **Mirrors**: Keep an ordered mirror array (`[base, ...others]`), promote whichever domain succeeded last, and fail over on error.
- **Fail loudly on site changes**: If expected selectors return empty or required fields vanish, throw a clear error instead of showing a blank screen.
- **Sound and long sessions**: For sound made with Web Audio, set `navigator.audioSession.type = 'playback'` before creating the `AudioContext`; it then goes on with the screen locked. Closing the mini app stops it: pause in `tide.app.onresume` so it does not start again by itself. Use `navigator.wakeLock` only while the user follows the screen without touching it (a timer, a breathing guide), and release it afterwards.
- **Cache & minimize requests**: Use `tide.cache.show` for lists and detail pages so repeat opens draw immediately and refresh quietly in the background (checking that the page is still on screen and restoring `scrollTop`). Keep `localStorage` for user bookmarks, settings, and progress. Never hammer a site with parallel bursts when a single page has the data.
- **Key progress by stable names**: Save watch/read progress by episode title/id rather than volatile stream URLs or domain names.

## 5. Common Mistakes to Avoid

- **Inline scripts or handlers**: `<script>...</script>` and `onclick="..."` are blocked by CSP. Put all JS in external files and bind events via `addEventListener`.
- **CDN dependencies**: `script-src 'self'` and `connect-src 'self'` block external JS/CSS/fonts/fetch. Bundle everything locally (plain JS/CSS is fast and small).
- **Giving up on a 403 of the simulator**: if the summary of `run` speaks of a plain 403 from Cloudflare, try `--net system` or the phone before you change the mini app.
- **Undeclared hosts**: `tide.fetch` rejects any domain (and any redirect target) not listed in `tideapp.json` `hosts`. Declare parent domains (e.g. `example.com` covers `api.example.com`).
- **Chrome-only APIs**: Simulator runs in Chrome, but the real app runs in **iOS 26 WebKit**. Avoid Chrome-only CSS/JS (e.g. `Navigation` API, WebUSB/WebSerial, `requestVideoFrameCallback` assumptions, non-standard regex edge cases).
- **Covers that are no pictures**: an address like `cover.b_0`, a `blob:` address in the site's page, or a picture with its tiles mixed up. See "Covers in pieces" in section 2; do not put a `tide.embed` in every card.
- **403 for pictures**: plain `<img>` sends no `Referer` (`Referrer-Policy: no-referrer`), so a 403 means the site requires its own `Referer` (empty `Referer` is refused too). `referrerpolicy` cannot give one and `tide.fetch` drops the header: use `tide.image`, and `tide.file` for anything that is no picture.
- **`http:` image URLs**: `tide.fetch` requires HTTPS on port 443. For `<img>` tags in web content, Tide allows plain `http:` pictures, though `https:` is preferred when available for reliability and privacy.
- **Caching signed video URLs**: Never persist `url`/`embed` stream addresses in `localStorage`. Tokens expire; fetch fresh in `source(index)`.
- **Trusting site HTML**: Never insert scraped HTML directly into `innerHTML`. Always extract text with `.textContent` and escape every interpolated string (`esc(s)` replacing `& < > " '`).

## 6. Hard Limits (Do Not Build)

- **No DRM or paywall circumvention**: Do not bypass login walls, paid subscriptions, Widevine/FairPlay DRM, or geo/access controls.
- **No password collection**: Never prompt for, store, or transmit user account credentials.
- **No ads or tracking**: No third-party analytics, ad SDKs, telemetry beacons, or hidden requests.
