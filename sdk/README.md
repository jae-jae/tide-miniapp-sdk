# Tide mini app SDK: the command line tool

`tideapp` creates, checks, packs, simulates, tests and pushes Tide mini apps. It has no dependencies.

You need Node.js 22 or later and Chrome, Chromium or Edge (`CHROME_PATH` points to another one). Run it as `node sdk/bin/tideapp.mjs`, or run `npm link` in `sdk/` once and use `tideapp`.

## Create (`new`)

Copies `template/` to a new folder and fills in `id` and `name`. The name goes into `i18n.json`, the same one for every language at first.

```bash
node sdk/bin/tideapp.mjs new ./my-app --id com.example.myapp --name "My App"
```

## Check (`check`)

Checks a folder or a `.tideapp` file against every rule of `SPEC.md`: manifest fields, size and number of files, safe paths, the icon, inline scripts and handlers, remote styles and `eval`, unknown fields, `i18n.json` and missing translations, texts that do not exist, `tide.fetch`, `tide.image`, `tide.file`, `tide.saveImage` and `tide.embed` to sites that are not declared, a missing `login` or `page` capability, and `steps.json` syntax and `when` conditions. Exits with an error code when there are errors.

```bash
node sdk/bin/tideapp.mjs check ./my-app
node sdk/bin/tideapp.mjs check ./my-app.tideapp --json
```

## Pack (`pack`)

Runs `check`, then writes a `.tideapp` file (a normal zip, without dotfiles). The same files always give the same package.

```bash
node sdk/bin/tideapp.mjs pack ./my-app -o /tmp/my-app.tideapp
```

## Make a subscription (`feed`)

Packs several mini apps (folders, `.tideapp` files, or a folder that holds them) into one folder and writes the list `apps.json`. Upload the whole folder to any https host; the address of `apps.json` is the subscription link.

```bash
node sdk/bin/tideapp.mjs feed ./app-one ./app-two --name "My Mini Apps" -o ./site
node sdk/bin/tideapp.mjs feed ./app-one ./app-two --name "My Mini Apps" -o ./site --keep-existing
```

Names from `i18n.json` go into the list in every language. Run it again to update: it keeps the name, and warns when files changed without a new version or when a mini app of the last run is missing. With `--keep-existing`, any `<id>-<version>.tideapp` that already exists in `-o` is validated and reused without repacking (preserving its exact bytes and `sha256`), while still warning if the app's source files differ from the kept package. The format is in `SPEC.md`, "Subscription".

## Simulator (`dev`)

Opens the mini app in a phone frame with the same rules as in Tide: its own origin, the exact Content-Security-Policy, the menu at the top right and the player. Beside it you see the log and every `tide.*` call, and can clear the cache, reopen the app, change the language and finish a login. It reloads when a file changes.

```bash
node sdk/bin/tideapp.mjs dev ./my-app --open
node sdk/bin/tideapp.mjs dev ./my-app --port 4173 --dark --lang en
```

Without `--lang` it uses the default language of `i18n.json`. When a site wants to check that a person is there, `dev` says so in the terminal and in the log, each time: pass the check in the Chrome window it opened, or the request waits.

## Screen sizes (`--size`)

`dev` and `run` show the screen of an iPhone 17 Pro. `--size` takes another one:

| `--size` | Points | Stands for |
|---|---|---|
| `narrow` | 320×693 | an iPhone set to larger text (Display Zoom); as narrow as the smallest window on an iPad |
| `small` | 375×667 | iPhone SE |
| `default` | 402×874 | iPhone 17 Pro |
| `large` | 440×956 | iPhone 17 Pro Max |
| `744x1133` | any width and height from 240 to 2000 | |

```bash
node sdk/bin/tideapp.mjs run ./my-app --steps ./my-app/steps.json --out /tmp/narrow --size narrow --both
```

Run `narrow` at least once: titles beside the menu, rows of buttons and long words break there first. Only the size changes. The status bar and the safe area at the bottom stay those of an iPhone without a home button, also for `small`, where a real iPhone SE has less of both.

## Mock data (`--map`)

`dev` and `run` can ask a server on this computer instead of a site, subdomains included:

```bash
node sdk/bin/tideapp.mjs run ./my-app --steps ./mock-steps.json --out /tmp/out --map site.example=http://127.0.0.1:4000
```

Repeat it for more sites. The mini app sees no difference and needs the same `hosts`. A new, empty profile is used and deleted afterwards, whatever `TIDEAPP_PROFILE` says, so the mock server never sees or changes your logins. In `dev`, pictures (`<img>`) still come from the real site, as your own browser loads them, except those of `tide.image`; `tide.file` is mapped too. The rules, and a complete mock server with a login, a check for humans and a 429, are in [docs/MOCK.md](../docs/MOCK.md).

## The network of macOS (`--net system`)

Some sites answer the simulator with a plain 403 and the phone normally: their protection (often Cloudflare) does not like the connections of Node. Such an answer has the status 403 or 503 and `server: cloudflare`, and no `cf-mitigated`, so there is no check to pass. `dev` and `run` say so in the log, and `run` counts them (`blockedCalls` in `report.json`). The mini app gets the answer as it came.

On a Mac, `dev` and `run` can send `tide.fetch` through the network of the system (URLSession), which is also what Tide uses on the phone:

```bash
node sdk/bin/tideapp.mjs run ./my-app --steps ./my-app/steps.json --out /tmp/out --net system
```

- It is off by default, and ends with an error on other systems. It needs nothing but macOS, no Xcode.
- It imitates nothing and passes no check. If a site refuses it too, look at the phone (`push`).
- A site may refuse the address of your network as well, whatever the client. With a proxy or VPN that changes its exit, the same request can get 200 once and 403 the next time.
- `hosts`, every redirect, cookies, the timeout and the 8 MB are checked by the simulator as always: the system gets one request at a time and never follows a redirect. The cookies, the cache and the passwords of macOS are not used. Its proxy settings are.
- Only `tide.fetch`. `tide.image`, `tide.file`, videos and `login` go on as before. Each request takes about 0.1 s longer.
- With `--map`, the requests to your server go the same way. `net` in `report.json` says which network a run used.

## Log in or pass a check (`login`)

Opens a visible Chrome window to log in to a site or to pass its check for humans. Closing its tab, or pressing Enter in the terminal, ends the command. The cookies are kept in a profile of its own, `~/.tideapp/chrome` (`TIDEAPP_PROFILE` changes it), which only your account can read.

```bash
node sdk/bin/tideapp.mjs login ./my-app https://site.example/login [--until https://site.example/me]
```

`dev` and `run` use a login afterwards. The pass of a check for humans may not work again: it expires, and many sites accept it only from the browser that passed it. When `dev` meets a check, it opens a window, and if the site refuses the simulator after that, sends the requests to it from this window. The window stays open until `dev` ends; when you close it, the next check opens a new one. `run` cannot do that.

`login` stops at once when another `dev` or `run` uses the profile with a Chrome that has no window, as nobody could see the page: end the command it names, then try again.

The message of a `verification` error tells what happened:

| Message | What to do |
|---|---|
| the check has not been passed yet | run the `tideapp login` command it shows |
| the site refused the pass | pass the check again; if it is refused again, the site does not accept the simulator: test with mock data (`--map`) or on a phone in dev mode (`push`) |
| the check was passed, but the request in the page of Chrome failed | read the reason at its end |

## Automated run (`run`)

Plays a list of steps in headless Chrome with real mouse and keyboard events, and writes screenshots and `report.json`.

```bash
node sdk/bin/tideapp.mjs run ./my-app --steps ./my-app/steps.json --out /tmp/out --both
```

`--light` is the default; `--dark` and `--both` are the others (`--both` writes to `<out>/light` and `<out>/dark`). `--lang` sets the language. A headless run cannot show a login window: the report then tells you which `tideapp login` command to run. The summary says how many `tide.fetch` calls returned `verification` (`verificationCalls` in `report.json`), in each theme; it does not change whether the run passes. With `--map` it says `with mock data`, and `mocked` in `report.json` names the servers. A failed step or an uncaught error of the page gives an error code. If a test causes errors on purpose, write `{ "allowErrors": true, "steps": [...] }`.

| Step | Example |
|---|---|
| `tap` | `{ "tap": ".btn" }`, `{ "tap": { "text": "Start" } }` |
| `type` | `{ "type": "coffee", "selector": "input[type=search]" }` |
| `press` | `{ "press": "Enter" }` |
| `scroll` | `{ "scroll": { "y": 400 } }` |
| `wait` | `{ "wait": 500 }`, `{ "wait": ".card" }`, `{ "wait": { "player": "playing" } }` |
| `screenshot` | `{ "screenshot": "home" }` |
| `eval` | `{ "eval": "document.title" }` |
| `expect` | `{ "expect": "document.querySelectorAll('.card').length > 0" }` |
| `player` | `{ "player": "next" }` (also `play`, `close`, `mute`) |
| `resume` | `{ "resume": { "away": 600000 } }` (calls `tide.app.onresume`) |
| `login` | `{ "login": true }` (what the next `tide.login` answers; `false` without it) |
| `page` | `{ "page": "close" }` (the user closes the page of `tide.openPage`) |
| `embed` | `{ "embed": "tap" }` (with `"x"` and `"y"` from 0 to 1 for another place than the middle), `{ "embed": { "url": "https://site.example/2" } }`, `{ "embed": { "state": "page" } }` (also `failed`, `ready`): what happens in the page of `tide.embed` |
| `translation` | `{ "translation": { "missing": ["ja"] } }` (languages that are not on the phone; `[]` for none), `{ "translation": { "prepare": false } }` (the user says no to the next `tide.prepareTranslation`) |
| `saveImage` | `{ "saveImage": true }` or `{ "saveImage": false }` (whether the next `tide.saveImage` is allowed to write to Photos; default `true`) |
| `when` | optional condition on any step: `{ "when": { "lang": "zh-Hans", "theme": "dark", "size": "narrow" }, ... }`; `lang` uses case-insensitive prefix matching (`"zh"` matches `"zh-Hans"`), each key takes a string or array, and unmatched steps are marked `skipped` |

`report.json` also includes an `images` summary (`total`, `loaded`, `pending`, `failed`, and sanitized `failures` with host/path only) so slow or blocked thumbnails stand out without failing the run.

`tide.saveImage` verifies the download, hosts, redirects, content type and 50 MB limit against the site (or `--map`), then simulates writing to Photos without touching the computer's photo library (`simulatedSavedImages` in `report.json`).

`tide.translate` is simulated too: a text comes back with a mark, `[zh-Hans] こんにちは`, always the same. Only traditional to simplified Chinese is real. The summary says how many calls (`simulatedTranslations`).

Pages of `tide.openPage` and `tide.embed` are only simulated, in `dev` and in `run`: a plain screen under the bar, or a striped area at the place of the element, stands for the site, which gets no request. The summary says how many (`simulatedPages` and `simulatedEmbeds` in `report.json`). Nothing in such a run tells how the site's page looks or behaves in Tide.

## On the phone (`push`, `log`, `shot`)

In Tide, turn on More → Mini Apps → Dev Mode and give the address it shows to `--to`, or put it in `TIDEAPP_DEVICE`:

```bash
node sdk/bin/tideapp.mjs push ./my-app --to http://192.168.1.20:8787/abcd…            # check, pack, install, open, then print the log for 3 seconds (--log <seconds>)
node sdk/bin/tideapp.mjs push ./my-app --to http://192.168.1.20:8787/abcd… --watch    # again after every change, and keep printing the log
node sdk/bin/tideapp.mjs log --to http://192.168.1.20:8787/abcd…                      # only the log (--watch keeps going)
node sdk/bin/tideapp.mjs shot --to http://192.168.1.20:8787/abcd… -o phone.png        # a picture of the mini app on the phone
```

The first push has to be allowed on the phone, and so does one that asks for more sites or permissions. Tide has to stay open, on the same network as the computer. The address also works with `curl`: open it to read how.

Lines marked `[check]` follow a site's check for a person, with a number for each request and each check:

```text
[check] request 1: GET site.example answered 403 and asks for a check
[check] request 1: waits for check 1
[check] check 1: opened site.example
[check] check 1: shown to the user
[check] check 1: passed after 8120 ms
[check] request 1: sent again, 200 after 310 ms, cf_clearance present
```
