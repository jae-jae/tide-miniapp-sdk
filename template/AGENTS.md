# Tide Mini App Template

Read the full developer guide at [`docs/AGENTS.md`](../docs/AGENTS.md) and the contract at [`SPEC.md`](../SPEC.md) before editing.

## Files
- `tideapp.json` — manifest (`id`, `name`, `version`, `hosts`, `capabilities`, `background`).
- `i18n.json` — every text of the interface, by language. `tide.t('key')` reads it; the name and description in `tideapp.json` refer to it with `$name` and `$about`.
- `site.js` — all site URLs, mirrors, fetching (`tide.fetch`), and parsing. Replace the built-in sample data with your target site's scraper or API client.
- `app.js` — UI tabs, `history.pushState` page stack, `tide.cache.show` list/detail caching with quiet refresh, `tide.app.onresume`, search, `localStorage` settings/bookmarks, and loading/empty/error/verification states.
- `app.css` — phone-first layout, light/dark tokens, capsule/safe-area spacing, 44 pt touch targets.
- `index.html` — static shell without inline scripts or handlers.
- `steps.json` — smoke test for `node sdk/bin/tideapp.mjs run <dir> --steps steps.json --out out/`.
