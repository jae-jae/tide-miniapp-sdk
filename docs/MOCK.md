# Testing with mock data

`--map` lets a server on your computer answer in place of a site. Use it for what the real site cannot show you on demand: an account with content, an empty list, a check for humans, too many requests, a broken answer. It also helps while a site refuses the simulator or needs a login you do not have.

```bash
node mock.mjs 4000 &
node sdk/bin/tideapp.mjs run my-app --steps my-app-mock.json --out /tmp/out --map site.example=http://127.0.0.1:4000
node sdk/bin/tideapp.mjs dev my-app --open --map site.example=http://127.0.0.1:4000
```

## Rules

- `site.example` covers its subdomains, as in `hosts`; of several entries that fit, the longest counts. Repeat `--map` for more sites. A site you do not map is still the real one.
- The server has to be on this computer: `http://` with `127.0.0.1`, `localhost` or `[::1]`, and no path.
- Permissions come first: `tide.fetch` to a site that is not in `hosts` fails, mapped or not.
- **Your logins stay out of it.** With `--map` the simulator takes a new, empty profile and deletes it at the end. It neither reads nor changes `~/.tideapp/chrome`, nor the folder in `TIDEAPP_PROFILE`, and `tideapp login` has no effect on it.
- The server gets path, query, body and the allowed headers of the request, and the name of the site in `x-forwarded-host`. `Set-Cookie` works as on the real site: with the `login` capability the cookies come back, without it they do not.
- `run` sends everything there: `tide.fetch`, pictures, videos and pages of players. In `dev`, the mini app runs in your own browser, which the simulator cannot redirect: **pictures (`<img>`) come from the real site there**. `tide.fetch`, `tide.image`, `tide.file`, videos and the windows for logins and checks are mapped.
- `tide.openPage` and `tide.embed` do not reach the server: the simulator never opens these pages, mapped or not, and shows a plain screen or area instead.
- Pictures of `tide.image` and files of `tide.file` bring their `referer` header, so the server can refuse the others as the real site does: `if (!req.headers.referer?.startsWith('https://www.site.example/')) return send(403, '');`. Send a real picture type for pictures: SVG is refused. In `run`, a picture that fails counts as an error of the page, as with any `<img>`: use `"allowErrors": true` when the steps cause it on purpose.
- The summary of `run` says `with mock data`, and `mocked` in `report.json` holds the map (`null` without one). Such a run shows that your screens work, not that the site still answers this way: finish with a run without `--map`, or on the phone.

## A small server

Save it as `mock.mjs` beside the folder of the mini app, not in it. It needs nothing but Node.js. Copy the shape of the answers from the real site and invent the content.

```js
// node mock.mjs [port]: stands in for https://site.example
import http from 'node:http';

const items = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, title: `Invented item ${i + 1}`, picture: `https://img.site.example/${i + 1}.svg` }));
let failure = ''; // 'challenge', '429', '500', … until it is set back

http.createServer((req, res) => {
  const url = new URL(`http://mock${req.url}`);
  const send = (status, body, headers = {}) => {
    const isText = typeof body === 'string';
    res.writeHead(status, { 'content-type': isText ? 'text/html; charset=utf-8' : 'application/json', ...headers });
    res.end(isText ? body : JSON.stringify(body));
  };

  // Switches, for the steps and for the pages below.
  if (url.pathname === '/mock/fail') {
    failure = url.searchParams.get('with') ?? '';
    return send(200, `Answers now: ${failure || 'normal'}`);
  }
  if (url.pathname === '/mock/login') return send(200, 'Logged in. Close this tab.', { 'set-cookie': 'session=demo; Path=/; Secure; HttpOnly' });
  if (url.pathname === '/mock/logout') return send(200, 'Logged out.', { 'set-cookie': 'session=; Path=/; Max-Age=0' });

  // A check for humans, as Cloudflare asks for it. `run` answers it with a `verification` error; `dev` shows this page.
  if (failure === 'challenge') return send(403, '<a href="/mock/fail">I am a person</a>', { 'cf-mitigated': 'challenge' });
  if (failure === '429') return send(429, { error: 'Too many requests' }, { 'retry-after': '30' });
  if (failure) return send(Number(failure), { error: 'Mock failure' });

  if (url.pathname === '/login') return send(200, '<a href="/mock/login">Log in</a>');
  if (url.pathname === '/me.json') {
    const isLoggedIn = /(^|; )session=demo(;|$)/.test(req.headers.cookie ?? '');
    return isLoggedIn ? send(200, { name: 'demo_user' }) : send(401, { error: 'Not logged in' });
  }
  if (url.pathname === '/items.json') return send(200, { items: url.searchParams.get('q') === 'nothing' ? [] : items });
  if (url.pathname.endsWith('.svg')) {
    return send(200, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9" fill="teal"/></svg>', { 'content-type': 'image/svg+xml' });
  }
  send(404, { error: 'The mock server does not know this address' });
}).listen(Number(process.argv[2] ?? 4000), '127.0.0.1', () => console.log('The mock server is ready.'));
```

## Steps for it

`{ "login": true }` is what the next `tide.login` answers; the one after it is `false` again, as without the step. No page is opened, so tell the server too. The mini app then asks the site who is logged in, as it should.

```json
[
  { "wait": ".item" },
  { "screenshot": "01-list" },

  { "eval": "tide.fetch('https://site.example/mock/login').then(r => r.status)" },
  { "login": true },
  { "tap": "#login" },
  { "expect": { "text": "demo_user" } },
  { "screenshot": "02-logged-in" },

  { "eval": "tide.fetch('https://site.example/mock/fail?with=429').then(r => r.status)" },
  { "tap": "#reload" },
  { "wait": ".error" },
  { "screenshot": "03-too-many-requests" },

  { "eval": "tide.fetch('https://site.example/mock/fail?with=challenge').then(r => r.status)" },
  { "tap": "#reload" },
  { "expect": { "text": "verification" } },
  { "screenshot": "04-check" },

  { "eval": "tide.fetch('https://site.example/mock/fail').then(r => r.status)" },
  { "tap": "#reload" },
  { "wait": ".item" }
]
```

The selectors are those of your mini app. The profile is new in every run and theme, and so is the login; what the server itself remembers (`failure`) stays: set it back at the end, and start the server again after a run that stopped halfway.
