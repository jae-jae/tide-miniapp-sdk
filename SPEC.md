# Tide mini apps — specification, format 1

A mini app is a small website, packed in one file, that runs inside Tide and may use a few things a web page
cannot: read other sites, and play a list of episodes in Tide's enhanced player. It is written on a computer,
usually by an AI, tested in the simulator (`sdk/`), then imported into Tide by hand.

This file is the contract. Tide (Swift) and the simulator (Node) both implement it; when they differ, one has a bug.
Steps for `tideapp run` are described in `docs/AGENTS.md`.
Both inject the same script, `MiniAppAPI.js`, which defines `tide`.

## Package

`Name.tideapp` is a ZIP. `tideapp.json` is at its top level (one enclosing folder is tolerated).

| Limit | Value |
|---|---|
| Whole package, unpacked | 32 MB |
| One file | 8 MB |
| Number of files | 500 |

A path that is absolute, contains `..` or `\`, or appears twice makes the package invalid. `__MACOSX/` and names starting with `.` are ignored.

### `tideapp.json`

| Field | | Rule |
|---|---|---|
| `format` | required | `1` |
| `id` | required | 3–100 characters, lower-case `a-z 0-9 . -`, at least one dot, starts and ends with a letter or digit. Importing the same `id` again updates the app and keeps its data. |
| `name` | required | 1–30 characters, or `$key`: see [Languages](#languages-i18njson) |
| `version` | required | `1.2.3` (three numbers) |
| `description` | optional | up to 200 characters, or `$key` |
| `author` | optional | up to 60 characters |
| `icon` | optional | path of a square PNG in the package, 180–1024 px. Without one Tide draws the first letter. |
| `entry` | optional | path of the first page; default `index.html` |
| `hosts` | optional | sites `tide.fetch`, `tide.image`, `tide.file`, `tide.saveImage` and `tide.embed` may reach. `example.com` covers its subdomains. No scheme, path, port, `*`, IP address or bare public suffix such as `co.uk`. At most 20. |
| `capabilities` | optional | any of `"player"` (use `tide.player`), `"login"` (requests to `hosts` carry the user's login, and `tide.login` works) and `"page"` (use `tide.embed`: pages of `hosts` appear inside the mini app with the user's login. A Tide before `tide.version` `6` refuses to install the package) |
| `background` | optional | `{ "light": "#rrggbb", "dark": "#rrggbb" }`, drawn behind the status bar and while loading. A page that changes its colour while it runs sets `<meta name="theme-color">`, and the status bar follows |

Unknown fields are ignored by Tide and reported as a warning by `tideapp check`. The user sees `hosts` and `capabilities` before installing, and again when an update asks for more.

### Languages: `i18n.json`

Optional. A file named exactly `i18n.json`, next to `tideapp.json`, holds the texts of the mini app in every language it has:

```json
{
  "default": "en",
  "strings": {
    "en":      { "name": "Reader", "about": "Read anywhere", "count": "{n} articles" },
    "zh-Hans": { "name": "阅读器", "about": "随时随地阅读", "count": "{n} 篇文章" }
  }
}
```

- `strings` has one flat list of texts per language. A language is a tag such as `en`, `zh-Hans` or `pt-BR`; upper and lower case are the same.
  `default` is one of them, and holds every text. The file has at most 1 MB.
- Which language: the one Tide is shown in (`tide.locale`). First the same tag, then a shorter one (`zh-Hans`, then `zh`), then any other of the
  same language (the first one by name), then `default`. A text that is missing in that language is taken from `default`.
- In `tideapp.json`, `"name": "$name"` and `"description": "$about"` take the text with that key, and the limits of the fields count for every language.
  `$$` at the start stands for a real `$`. No other field can refer to a text. Without an `i18n.json`, `$` means nothing special.
- In the pages, `tide.t('count', { n: 12 })` gives the text.
- A file with this name that breaks these rules makes the package invalid.

## Subscription

A subscription adds several mini apps with one link, and keeps them up to date. The link points to a JSON file
(at most 1 MB), which any static host can serve. `tideapp feed` in the SDK writes it.

```json
{
  "tideapps": 1,
  "name": "My mini apps",
  "description": "optional",
  "apps": [
    { "id": "com.example.reader", "version": "1.2.0", "name": "Reader", "url": "com.example.reader-1.2.0.tideapp", "sha256": "…" }
  ]
}
```

| Field | | Rule |
|---|---|---|
| `tideapps` | required | `1` |
| `name` | required | 1–40 characters |
| `description` | optional | up to 200 characters |
| `apps` | required | 1–50 entries, each `id` once |
| `apps[].id`, `apps[].version` | required | the same as in the package's `tideapp.json`; a package that says otherwise is refused |
| `apps[].url` | required | the `.tideapp`, absolute or relative to the subscription link; https if the link is https |
| `apps[].name` | optional | shown before the package is downloaded |
| `apps[].names` | optional | the same name by language, `{ "en": "Reader", "zh-Hans": "阅读器" }`; `tideapp feed` fills it in from `i18n.json` |
| `apps[].sha256` | optional | of the `.tideapp`, 64 hex digits; a package that differs is refused |

- The user sees the sites and capabilities of every mini app, chooses which to add, and can remove any of them later.
- Tide reads the link once a day. A higher `version` is installed by itself, unless it asks for more sites or
  capabilities: then the user has to confirm it. A lower version is ignored.
- Mini apps listed later are shown to the user, never added by themselves. One that leaves the list stays installed.
- The link should be https. Over http, others on the network can see and replace the packages: Tide warns before it
  reads the link and marks the subscription as not encrypted. Apart from that it works the same.
- The user can turn a subscription, or one mini app, off and on again. While it is off, its mini apps are not on the
  start page, cannot be opened and are not updated; their data is kept.
- A subscription never replaces a mini app that came from a file or another subscription unless the user chooses so.
- `tidebrowser://miniapps?url=<link>` opens the link in Tide, for a QR code or a button on a web page.

## Page environment

- Files are served from the mini app's own origin; `/x/y.js` is the file `x/y.js`. A missing file is a 404. There is no fallback to the entry page.
  The folder `__tide__` belongs to Tide (`tide.image`, `tide.file`): a file of the package in it is never served, and `tideapp check` refuses it.
- Content Security Policy, sent with every file:
  `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: http: data: blob:; media-src 'self' blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`
  So: no inline `<script>`, no `onclick=""`, no CDN, no `eval`. Pictures may come from any site.
- `Referrer-Policy: no-referrer` is sent with every file, so a plain `<img>` never sends the mini app's internal address as `Referer`. For pictures whose site requires its own `Referer`, use `tide.image`.
- `navigator.wakeLock.request('screen')` keeps the screen on, as in Safari: until it is released, or the mini app leaves the screen. Ask only while the user follows something without touching it.
- Web Audio goes on in the background and with the screen locked after `navigator.audioSession.type = 'playback'`, and ignores the silent switch. Sound stops when the user closes the mini app.
- The app cannot navigate away from its own files, nor to an address in `__tide__`. `history.pushState` works, and swiping from the left edge goes back.
- `localStorage` and IndexedDB work, belong to this mini app only, and are erased when it is removed. Cookies of the browser are never visible to the mini app, not even with `login`.
- The engine is WebKit of iOS 26. The simulator uses Chrome, so avoid Chrome-only features.
- Tide draws a capsule (menu and close) in the top right corner, above the page. Keep the top `--tide-capsule-height` × right `--tide-capsule-width` free; both are CSS variables on `<html>` (108px and 48px, margins included).
- `viewport-fit=cover` and `env(safe-area-inset-bottom)` work. The page starts below the status bar. While a player is docked at the top, the page is shorter and starts below it.
- Light and dark mode follow the system (`prefers-color-scheme`).
- Closing a mini app does not always end it: Tide may keep the page in memory for about 10 minutes and show it again as it was
  when the user comes back (see `tide.app.onresume`). At any other time the app starts from its entry page.

## `tide`

Every function except `tide.t` and `tide.image` returns a Promise. A failure rejects with an `Error` that has a `code`:
`bad_request` (wrong arguments, or not a full address), `denied` (the site is not in `hosts`, the address is not https on port 443, the capability is not declared, or the user has not just tapped), `verification` (the site wants to check that a person is there, and the user has not done it), `network`, `timeout`, `too_large`, `cancelled`, `limit`, `internal`.

### `tide.version`, `tide.platform`
`11`; `'ios'` or `'simulator'`. Do not branch on the platform except for diagnostics.
An older Tide lacks what came later. Ask for the function, not for the number: `typeof tide.saveImage === 'function'` (since `11`), `typeof tide.player?.seek === 'function'` (since `11`, with `audio: true` compact audio mode), `typeof tide.translate === 'function'` (since `10`, with `prepareTranslation`), `typeof tide.embed === 'function'` (since `7`; `fill` and `whole` since `8`, `overlay` since `9`; an older one leaves them out), `typeof tide.openPage === 'function'` (since `6`), `typeof tide.file === 'function'` (since `5`), `typeof tide.image === 'function'` (since `4`).

### `tide.t(key, values?)` → string, `tide.locale`
The text with that key from `i18n.json` in the user's language, at once (no Promise). `{name}` in the text is replaced by `values.name`; a
placeholder without a value stays as it is. A key that does not exist gives the key itself and a warning in the log.
The result is plain text: escape it like any other before it goes into HTML.

`tide.locale` is the language Tide is shown in, such as `zh-Hans` or `en`. It is there with or without `i18n.json`: use it for dates and numbers
(`toLocaleDateString(tide.locale)`), or to ask a site for a language. `navigator.language` may say something else. It does not change while the mini app runs.

### `tide.fetch(url, options?)` → `{ status, url, headers, text }`
Reads a declared site without CORS. HTTPS on port 443 only, at most 8 MB, redirects only to declared sites.
- `method`: GET (default), POST, HEAD, PUT, PATCH, DELETE. `body`: a string of at most 1 MB.
- `headers`: only `accept`, `accept-language`, `content-type`, `cache-control`, `if-modified-since`, `if-none-match`, `x-requested-with` are sent; others are dropped.
- `timeout`: milliseconds, default 45000, at most 120000.
- `responseType: 'base64'`: the result has `base64` instead of `text`.
- `credentials`: with the `login` capability, `'include'` (default) sends the cookies that Tide's browser has for this address,
  and keeps the ones the site sets, exactly as if the user had opened it in a tab; `'omit'` sends no login. Without the capability
  no login is ever sent. The mini app never sees a cookie: `set-cookie` is removed from `headers`.
- Requests carry the user agent of Tide's browser.
- Some sites check for a person first (Cloudflare and the like: status 403 or 503 with `cf-mitigated: challenge`). Tide then shows that page of the
  site to the user, and answers the call with the real response once the check is passed. There is nothing to do for
  the mini app, and the time does not count for `timeout`. If the user closes the page the call fails with
  `verification`; show a button to try again. Several calls to one site share one check. A site can still refuse afterwards.
- Pictures loaded with `<img>` carry no login. For a picture that needs one, use `responseType: 'base64'` and a `data:` address.
- `url` is the address after redirects. `headers` has lower-case names. A 404 or 500 is a normal result; check `status`.

### `tide.image(url, { referer })` → string
The address of a picture that its site only gives to its own pages: those that answer 403 to a plain `<img>`, as they look at the `Referer`.
It comes at once (no Promise) and works wherever a picture does: `<img>`, also with `loading="lazy"`, `background-image`, a canvas, which can be read afterwards.
```js
const src = typeof tide.image === 'function' ? tide.image(item.thumb, { referer: 'https://www.site.example/' }) : 'placeholder.svg';
```
- `url` is the picture, `referer` the page it is shown on; it is sent as given, without `#…`. Both have to be on sites in `hosts`, HTTPS on port 443, and so does every
  redirect (at most 10). An argument that is not a full address throws `bad_request` at once. Everything else is checked each time the picture is loaded, so
  an address that was saved does not outlive a site that left `hosts`.
- A failure is the `error` event of the `<img>`. The log says why, with the name of the site and no address.
- Pictures only: status 200 and a `content-type` of `image/…`. SVG is refused, as it is a document that can hold scripts; so is a picture sent as `application/octet-stream`.
- No login is sent, not even with `login`, and no cookie is kept: as with `credentials: 'omit'`, only the cookies of a passed check go along. A picture does not open such a check:
  call `tide.fetch` for the site, then load the picture again.
- At most 20 MB per picture, 30 seconds without data, 120 seconds in all, and 6 at once per mini app: the others wait their turn.
- The bytes are shown as they arrive. An `<img>` that gets another address or is taken out of the page stops loading; put back, it starts again. Pictures pause while the
  mini app is closed but kept in memory.
- Tide keeps the pictures on the device for as long as the site's cache headers allow: up to 160 MB per mini app, single ones up to about 8 MB. They count as its cache: the user
  can clear them, and they go when the mini app is removed. `tide.cache.clear()` leaves them.
- For pictures any page may show, use their own address in `<img src>`. The address made here is for this mini app only: do not give it to `tide.fetch`, `tide.openURL` or the player.

### `tide.file(url, { referer, signal? })` → [`Response`](https://developer.mozilla.org/docs/Web/API/Response)
The bytes of a file that its site only gives to its own pages, such as a ZIP with the frames of an animation, or of one too large for `tide.fetch`. It is the `Response` of
the browser's own `fetch`: read it whole with `arrayBuffer()` or `blob()`, or piece by piece from `body` to show how far it is. The bytes do not go through a string, so 50 MB are no problem.
```js
const stop = new AbortController();
const file = await tide.file(url, { referer: 'https://www.site.example/works/1', signal: stop.signal });
if (file.status !== 200) throw new Error(`HTTP ${file.status}`);
const total = Number(file.headers.get('content-length')), parts = [];   // 0 if the site does not say
let got = 0;
for (const reader = file.body.getReader(); ;) {
  const { done, value } = await reader.read();
  if (done) break;
  parts.push(value);
  got += value.length;
  if (total) showProgress(got / total);
}
const zip = await new Blob(parts).arrayBuffer();
```
- `url` and `referer` follow the rules of `tide.image`: both on sites in `hosts`, HTTPS on port 443, and so is every redirect (at most 10), checked at every call. No login is
  sent, not even with `login`, and no cookie is kept; only the cookies of a passed check go along.
- It resolves when the site has answered. A 404 or 403 is a normal result without a body: check `status`. Otherwise it rejects with one of the codes above; `verification` when the site asks for a
  check: call `tide.fetch` for the site, which shows it, then ask for the file again.
- `signal`: `abort()` ends the request, whether it waits, runs or is being read, and the call rejects with `cancelled` (a read that is under way with `AbortError`). Abort what nobody needs any
  more: a file that is not read goes on loading. Leaving the page and closing the mini app end it too.
- When it breaks off halfway, the read rejects with a `TypeError`, and the log says why, with the name of the site and no address. Half a file never passes for a whole one.
- The only header is `content-length`, present if the site tells the size; `content-type` is always `application/octet-stream`. The content is not looked at: a site may answer 200 with a page
  that says no, so check that it is what you expect.
- **It is data and nothing else.** Only this call gets it: a `<script>`, a style, an `import`, a `Worker`, an `<img>`, a frame or a link to its address gets nothing, and the site is not asked.
- At most 50 MB (`too_large`), 30 seconds without data, 10 minutes in all, and 2 at once per mini app: the others wait their turn. Pictures have their own turns, so neither holds up the other.
  Files pause while the mini app is closed but kept in memory, then start again by themselves; the page gets each byte once.
- Tide keeps files on the device for as long as the site's cache headers allow, apart from the pictures: up to 200 MB per mini app, single ones up to about 10 MB. They are for this mini app only, count as
  its cache, and go when the user clears it or removes the mini app; `tide.cache.clear()` leaves them. The simulator keeps none. Keep what has to stay in IndexedDB.
- There is no unpacking: read the ZIP yourself.

### `tide.saveImage(url, options?)` → `true`
Saves an image directly to the user's Photos library. Needs no capability.
```js
saveButton.addEventListener('click', async () => {
  await tide.saveImage(item.fullUrl);
});

saveArtworkButton.addEventListener('click', async () => {
  await tide.saveImage(item.origUrl, { referer: 'https://www.site.example/artworks/1' });
});
```
- Works only right after a tap (`denied` otherwise), one tap for each call.
- `url`, optional `referer` (sent without `#…`), and every redirect (at most 10, else `limit`) must be HTTPS on port 443 on a site in `hosts` without a user name or password (`denied`). Wrong arguments or non-full addresses reject with `bad_request`.
- No login is sent, not even with `login`, and no cookie is kept: as with `credentials: 'omit'`, only the cookies of a passed check go along. A challenge response (`cf-mitigated: challenge`) rejects with `verification` without showing the check: call `tide.fetch` for the site first, then try again.
- Any HTTP status other than 200 rejects with `network`.
- Pictures only: `content-type` must be `image/…`. SVG and `+xml` types are refused (`denied`).
- At most 50 MB (`too_large`), 30 seconds without data and 120 seconds in all (`timeout`).
- One save at a time (`limit`): refused while another save, a page, a login or a check is open.
- If Photos permission is denied, it rejects with `denied`. Cancelled (`cancelled`) if the mini app is closed, reloaded or parked meanwhile.
- The log names only the site, never the address.
- In the simulator the download and rules are verified, and writing to Photos is simulated without touching the computer's photo library (`simulatedSavedImages`).

### `tide.translate(texts, { to?, from? })` → `[{ text, from, status }]`
Translates on the device with Apple's translation. It never asks the user anything and sends nothing to a server of Tide or of the mini app. Needs no capability.
```js
const texts = items.map(item => item.title);
if (typeof tide.translate === 'function') {
  const results = await tide.translate(texts, { from: ['ja', 'en', 'zh-Hant'] });   // to: the language of Tide
  results.forEach((result, i) => { items[i].shown = result.text; });
  downloadButton.hidden = !results.some(result => result.status === 'missing');
}
```
- One result for each text, in the same order. `text` is always there to be shown: the translation, or else the text as it was. `from` is the language it is in (`ja`, `en`, `zh-Hant`, …; no region), or `null`. `status`:
  - `translated`: `text` is the translation.
  - `same`: it is in the language of `to` already.
  - `missing`: Tide could translate it, but the language is not on this device yet. Offer a button that calls `tide.prepareTranslation({ from: result.from, to })`. Other languages in the same call are translated all the same.
  - `unknown`: nobody can tell the language (`from` is `null`: numbers, symbols, a word or two), or there is no translation between the two (`from` says which).
- `to`: a language such as `zh-Hans` or `en`; default `tide.locale`.
- `from`: the languages the texts may be in, at most 20. **Give it whenever you can**: a title of a few characters can be in several languages, and a text in none of these is `unknown`. On doubt, the one named first
  counts. Kana means Japanese and hangul Korean.
- **Traditional to simplified Chinese changes the characters, not the words**: 資訊 becomes 资讯, not 信息. Apple has no translation for it; Tide does it itself, without a download. The language is decided first, so that Japanese
  such as 僕達 is not turned into Chinese characters. A Japanese title without any kana can still be taken for Chinese, or the other way round: leave `ja` out of `from` if the site has no Japanese.
  From simplified to traditional Chinese there is nothing (`unknown`).
- At most 200 texts, 5,000 characters each and 50,000 in all (`too_large`; characters as `length` counts them). One call runs at a time and up to 10 more wait for it, in order; beyond that `limit`. Put the texts of a screen into one call, and keep results in `tide.cache`.
- Rejects with `bad_request` for wrong arguments, `cancelled` when the page is closed or loaded again meanwhile, and `internal` when Apple's translation fails altogether. A mini app that is kept in memory gets its answer.
- In the simulator a translation is the text with a mark, `[zh-Hans] こんにちは`, always the same; only traditional to simplified Chinese is real. Languages are told apart more roughly there.

### `tide.prepareTranslation({ from, to? })` → `boolean`
Has the user download a language for `tide.translate`, in the system's own dialog. One language in, one out: `{ from: 'ja', to: 'zh-Hans' }`; `to` is `tide.locale` by default.
```js
downloadButton.addEventListener('click', async () => {
  if (await tide.prepareTranslation({ from: 'ja' })) translateAgain();
});
```
- Works only right after a tap (`denied` otherwise), one tap for each call.
- `true` when the language is there, at once and without a dialog if it was there before. `false` when the user said no, or the download is not done yet: then keep the button.
- Rejects with `bad_request` (no such language, or no translation between the two), `limit` (the dialog, a page, a login or a check is open), `cancelled` (the mini app was closed, sent to the background or loaded again meanwhile) or `internal`.
- The languages belong to the system: all apps share them, and the user removes them in Settings.

### `tide.openURL(url)`
Opens an http(s) page in a browser tab; in private browsing, in a private one. The mini app goes to the background and stays in memory for a while. Works only right after a tap (`denied` otherwise), and not while a page of `tide.openPage` is open (`limit`).

### `tide.openPage(url)` → `true`
Opens any http(s) page over the mini app, without leaving it. It is the browser: the user's logins, cookies, ad rules, scripts and settings are there, links lead anywhere, and new windows, downloads, videos and
the camera work as in a tab. Tide draws a bar with back, the name of the site, a menu (reload, move to the tabs) and close. The mini app stays as it is below: after closing, the list is where the user left it.
```js
article.addEventListener('click', async () => {
  try {
    await tide.openPage('https://www.site.example/read/12');   // the answer comes when the user has closed it
    markRead(12);
  } catch (error) {
    if (error.code !== 'limit') toast(error.message);
  }
});
```
- Needs no capability, and the site need not be in `hosts`. The mini app learns that the page was closed and nothing else: not whether it loaded, nor its address, title or content.
- Call it in the handler of a tap, before anything slow. Tide itself checks that the user has just tapped, one tap for each call. The user is not asked.
- `true` when the user has closed the page or moved it to the tabs. Rejects with `bad_request` (not a full http or https address, or one with a name and password), `denied` (no tap), `limit` (a page is already
  open, or a login or a check is) or `cancelled` (the mini app was closed, reloaded or lost its page meanwhile). A page that does not load is no error: the user sees why.
- While it is open, `tide.login` rejects with `limit`, and a request that meets a check for humans with `verification`, without showing the check: ask again after the page is closed.
- In private browsing the page is private too. In the simulator no page is opened: a plain screen stands for it.
- `tide.version` `6` had a narrower one, which needed the `page` capability and a site in `hosts`, asked the user and had no login. It rejects with `denied` where this one works: use `tide.openURL` then.

### `tide.embed(url, options)` → view (needs the `page` capability)
Shows **the content of a site's page inside the mini app**, in the place of one of its elements, and nothing else of the page: no header, menu, sidebar or advertisement around it. For what a mini app cannot
rebuild from data, such as comic pages that the site's own script puts together. The list, the bars and the buttons stay yours.
```js
const view = await tide.embed('https://www.site.example/read/12', {
  into: '#stage',                  // an element of the mini app, or a selector for one: the content takes its place and size
  content: '#viewer, .viewer',     // CSS selector: what to keep of the page
  hide: '.viewer .ad',             // optional: what to leave out of it
  background: '#111',              // optional: the colour around and behind the content
  fill: '#viewer .pages',          // optional: the part of the content that takes the height the rest of it leaves
  whole: '#login, .buy',           // optional: when one of these is to be seen, the whole page is shown at once
  overlay: '.sheet, .dialog',      // optional: floating menus or sheets outside content; expands over the mini app while shown
});
view.onchange = ({ state, url, overlay }) => { spinner.hidden = state !== 'loading'; };
view.ontap = ({ x, y }) => { if (x > .3 && x < .7) toggleBars(); };
await view.load('https://www.site.example/read/13');   // the next chapter, in the same place
view.close();
```
- The page is the site's own, as in a tab: the user's logins and cookies of the browser (never those of a private tab), its scripts, its settings and the ad rules. It loads completely; only what is not `content` is not drawn.
  No `login` capability is needed. **The mini app cannot read the page, run anything in it or style it** beyond these options.
- `url` and every page it leads to: a site in `hosts`, HTTPS on port 443; anything else rejects with `denied`. `tide.embed` rejects with `bad_request` for a wrong option. It resolves when the page has been asked for, not when it is there.
- `view.state`, `view.overlay`, and `onchange` with every change of `state`, `url` or `overlay`:
  - `loading`: nothing is drawn, so what the element holds shows through. Put a spinner there.
  - `ready`: the content is there and drawn.
  - `page`: the page is there without `content`, for example a login, a check for humans, or a site that looks different now. Tide shows the whole page with a bar naming the site. When the content comes, it goes back to `ready`.
    Tide gives the content a few seconds to appear first. With `whole` it need not wait.
  - `failed`: the page did not load. Tide shows why, and a button to try again.
- `view.url` follows the page, and is the new address from the start of `view.load()`. When the user taps the site's own "next", update your title from it.
- `fill`, for a site that gives its viewer a height of its own, such as 500 pixels on a phone: name one element, and it gets the height of yours, less what the other parts of `content` need, for example a row of buttons
  below it. Room is kept only for parts that `content` names, and not for those the site places with `position: absolute` or `fixed`. It follows every change of size, and the page hears of it with a `resize` event. A tall text that scrolls needs no `fill`.
- `whole`, for what the content is of no use without, such as a login or an offer to buy that the site draws outside `content`, or a class that only locked pages have. The page is shown whole as long as the site shows such an element,
  also when the content is there. One that is in the page but hidden (`display`, `visibility`, `opacity: 0`, no size) does not count.
- `overlay`, for a floating menu, bottom sheet, or dialog that the site draws outside `content` (or that needs more room than the element), such as a player's settings menu. While the site shows such an element, Tide shows it along with
  `content` — keeping the rest of the page hidden and without switching to the whole-page bar — and temporarily expands the view to cover the mini app's screen (transparent around the content and overlay) so sheets sit at the bottom and backdrops dim the screen.
  When the site hides it again, the view returns to the element's place and size. `view.overlay` is `true` meanwhile and resets to `false` on `view.load()` and when `state !== 'ready'`. Hidden elements (`display`, `visibility`, `opacity: 0`, no size) do not count, and neither does one that is moved off the screen (for example with `transform`). `whole` takes precedence over `overlay`.
- `ontap`: a tap that is for nothing in the page (no link, button, field or video), with `x` and `y` from 0 to 1 in the element. The page gets the tap too: many viewers turn the page at the edges, so use the middle.
  Some turn it wherever they are tapped: then leave `ontap` alone, or bars come and go with every page. While `view.overlay` is `true`, `ontap` is not called (taps go to the overlay and its backdrop).
- **It lies over the element.** Its place, its size and whether it is visible follow the element, also while it moves. **Nothing of the mini app can lie over it**: give the element less room when bars appear, and hide it
  (`hidden`, `visibility`, `opacity: 0`) or `close()` it for a sheet or dialog. It is not cut by a parent with `overflow`, and does not take on rounded corners. Smaller than 200 × 200 points it is not shown.
- The content scrolls inside the element. Let the element fill the screen or the space between the bars, not sit in a scrolling page.
- `content`, `hide`, `fill`, `whole` and `overlay` are looked for in the page itself, not in its frames or shadow roots, and cannot use `:has()`. If several elements fit, all are shown. The content keeps the site's own layout and style.
- A tap on a link to another site opens it as `tide.openPage` does. Other apps, downloads, and new windows and redirects to other sites are refused. The user can open the whole page from the menu of the mini app, which names the site.
- One at a time: a new one closes the old. It ends with `view.close()`, when its element has been out of the document for 3 seconds, and with the page of the mini app. While the mini app is in the background, or a page lies over it, its videos pause.
- In the simulator the site is not opened: a striped area stands for the content and shows its place, `content` and size. Only the phone tells whether `content` is right.

### `tide.login(url, options?)` → `boolean` (needs the `login` capability)
Opens a page of a declared site over the mini app, where the user logs in as in the browser; the login is shared with the browser's own tabs.
Call it from a button, after a request has shown that the user is not logged in.
- `until`: an address of a declared site. The page closes by itself when the user arrives at an address that starts with it, such as
  the profile; an address without a path means the home page only. The page it starts on does not count. Without `until` the user taps Done.
- `true` when the page closed that way or with Done, `false` when the user cancelled. Then ask the site again: only its answer says who is logged in.

### `tide.cache`
Keeps data between visits, so that the app shows something at once and refreshes it quietly.
```js
await tide.cache.show('home', loadHome, (home, info) => draw(home), { fresh: 60_000 });
```
- `show(key, load, render, { fresh = 0 }?)`: calls `render(value, { cached: true, savedAt })` with the saved value at once, then
  `load()`, saves what it returns, and calls `render(value, { cached: false, savedAt })` if it is different. With nothing saved it only loads.
  A saved value younger than `fresh` milliseconds is not loaded again. If `load` fails and there was a saved value, `render` is called
  once more with it and `{ cached: true, savedAt, error }`; with nothing saved `show` rejects. Resolves to the value shown last.
  The user may have moved on before the second `render`: check that its page is still the one on screen.
- `get(key)` → `{ value, savedAt }` or `null`; `set(key, value)`; `delete(key)`; `clear()`. `savedAt` is in milliseconds, like `Date.now()`.
- Values are anything JSON can hold, at most 2 MB each (`too_large`); keys have 1–200 characters. 20 MB per mini app: beyond that the values saved
  longest ago go first. The user and the system can clear it at any time: keep what must not be lost in `localStorage` or IndexedDB.
- With `login`, what a site shows a logged-in user is saved too. Put the user's name or id in the key if the site has several accounts.

### `tide.app.onresume`
`tide.app.onresume = ({ away }) => { … }` is called when the user comes back to a mini app that was kept in memory; `away` is the
time since it was closed, in milliseconds. Refresh quietly if it was long enough for the content to change.

### `tide.player` (needs the `player` capability)
```js
tide.player.onchange = ({ state, index, position, duration, message }) => { … };
await tide.player.open({
  title: 'Series',
  episodes: [{ title: 'Episode 1' }, { title: 'Episode 2' }],
  index: 0,          // which one to start with
  position: 0,       // seconds
  audio: false,      // true: compact audio bar instead of a 16:9 video canvas
  source: async index => ({ embed: 'https://player.example/?v=1', referer: 'https://site.example/play/1' }),
});
await tide.player.go(1);
await tide.player.seek(30);
await tide.player.close();
```
- `source(index)` is asked when an episode is about to play, and ahead of time for the next one. Return either
  - `{ url, referer? }`: a video file or HLS list, played as is; or
  - `{ embed, referer }`: the page of an embedded player. Tide loads it out of sight and finds the video. `referer` is the page it is normally embedded in.
  Return a fresh address every time: signed ones expire. No DRM. Video and embed addresses need not be in `hosts`; http and https are both allowed. With `login`, the ones that are in `hosts` get the user's cookies.
- `audio`: optional boolean (default `false`). When `true`, Tide shows a compact audio bar instead of a 16:9 video canvas. Tide also collapses into the compact audio bar automatically when the media has no video track.
- `seek(position)`: jumps to `position` seconds (a non-negative finite number, clamped to the media's duration). Cancels any next-episode countdown and emits an updated `onchange` state. Rejects with `bad_request` if no player is open or `position` is invalid, and `denied` without the `player` capability.
- One player per mini app. `open` again replaces the list. At the end Tide counts down 5 seconds and plays the next episode.
- `state`: `loading`, `playing`, `paused`, `ended`, `failed` (with `message`), `closed`. `position` and `duration` are seconds and are present except in `loading` and `failed`. While playing it is called about every 2 seconds: save progress here.
- `open` resolves when the request is accepted, not when the video plays.

## Host protocol (for the two implementations, not for mini apps)

Calls through `__tideHost.call(op, data)`: `fetch`, `openURL`, `player.open` `{ list, title, titles, index, position, audio }`, `player.go` `{ index }`, `player.seek` `{ position }`, `player.close`, `log` `{ level, message }`,
`login` `{ url, until? }` → boolean, `openPage` `{ url }` → `true`, `saveImage` `{ url, referer? }` → `true`, `translate` `{ texts, to, from }` → `[{ text, from, status }]`, `prepareTranslation` `{ from, to }` → boolean, `embed.open` `{ id, url, content, hide?, background?, fill?, whole?, overlay?, frame }`, `embed.load` `{ id, url }`, `embed.frame` `{ id, frame }`, `embed.close` `{ id }`, `cache.get` `{ key }` → `{ text, savedAt } | null`, `cache.set` `{ key, text }`, `cache.delete` `{ key }`, `cache.clear`,
`image.stop` `{ addresses }`: no `<img>` shows these pictures any more. WebKit would go on loading them, so the host ends the requests; Chrome does it by itself.
`tide.image` gives `/__tide__/image?url=…&referer=…`, both percent-encoded. The host answers it with GET, for pages of the mini app only, and trusts nothing in it.
`tide.file` reads `/__tide__/file?url=…&referer=…` the same way, with the header `X-Tide-File: 1`. Without it the host answers 403 and asks no site: no tag, `import`, worker or link can send a header, and WebKit
does not tell a scheme handler what a request is for. The answer is always `application/octet-stream` with `nosniff`, `no-store` and the policy `default-src 'none'; sandbox`. `X-Tide-Result` in it means there is
no file: the status of the site if that is not 200, or else the code of the error, with the message as the body. The host refuses to open anything in `__tide__` as a page.
`__tideHost` also carries `locale` and `strings`: the texts for that language, with the missing ones filled in from `default`.
The host calls `__tideReceive('player', state)`, `__tideReceive('resume', { away })`, `__tideReceive('embed', { id, type: 'change', state, url, overlay } | { id, type: 'tap', x, y })` and `await __tideSource(list, index)` → `{ ok, value } | { ok, code, message }`.
Calls are accepted only from the main frame of the mini app's own origin.
The host keeps the last 200 log lines (page errors, failed calls, failed files) for "copy error report". While dev mode is on in Tide, a mini app pushed from a computer also reports `console.debug`, `log` and `info`, and the computer can read them (`tideapp push`).
A check by a site is logged in Tide with the level `check`: a number for each request that met it and for each check, whether the page was shown, how it ended,
and the status of the request sent again. Only the site's name is logged, no address and no cookie.
Finding a video in an `embed`: 11 s, then one new attempt of 15 s, then `failed`. Found addresses are reused for at most one hour.
A check by the site: one page per site at a time; calls that meet the check meanwhile wait for it, then each is sent once more. After the user has
closed it, calls to that site fail with `verification` for 3 s without showing it again, so that calls that were already on their way do not open it once more. A mini app that is not on screen never shows it.
`openPage`, `saveImage` and `openURL`: `navigator.userActivation` in the API is only for a clear error. The host hears taps itself, in a script world the page cannot see, and one tap counts once, for 5 seconds. A page of `openPage`
is a tab of the browser that is not in the list of tabs: no `tide`, no `tide-app:` addresses. Neither its address nor its title is logged or answered. `saveImage` logs only the site name, never the address or query string.
`embed`: `frame` is `[x, y, width, height]` in points of the mini app's window, all 0 while the element is not visible. `id` is new for every view; the host ignores calls with an old one, and the API events with one.
The content is singled out by a style sheet in a script world of its own, built through `selectorText`, so an option can only ever be a selector or a colour. The log names the site, never the address.
`translate`: the script sends one call after another, and the host answers a second one with `limit`. It checks the limits itself. The log names languages and numbers, never a text.
Languages are told apart by the writing first, then by Apple's recognizer; each language is translated on its own, 48 texts or 9,000 characters at a time. `prepareTranslation` checks the tap as `openPage` does.
Without `login`, and with `credentials: 'omit'`, only the cookies of the check itself (`cf_clearance`, `__cf_bm`, `_cfuvid`) are sent.
