# localtime

A fast, static, installable world-time board. Read every place in your own
time format instead of converting in your head.

Live: https://codehit-apps.github.io/localtime/

## Features

- Compare many timezones on a shared, scrollable hourly grid.
- Tap any hour to pin that moment across every row.
- Per-board time format: your own local convention by default, or am/pm, 24h,
  both, or each row in its own local convention.
- Search by city, country, IANA id, abbreviation, or offset (for example
  "oslo", "norway", "pst", "jst", "gmt+8", "utc-5").
- Full IANA timezone list straight from the browser, plus a bundled set of
  city aliases (for example Osaka resolves to Asia/Tokyo).
- Date picker and previous / today / next day navigation.
- Shareable links: the URL always reflects the current view (zones, format,
  date, and pinned hour), and "Copy link" puts it on your clipboard.
- Installable PWA with offline support.
- Light and dark themes.

## Tech

No build step and no runtime dependencies - plain HTML, CSS, and JavaScript.
All timezone math uses the browser's `Intl` APIs, so the page loads instantly.

- `index.html`, `styles.css`, `app.js` - the app.
- `tz-locale.js` - generated timezone metadata (country names, search aliases,
  hour conventions, abbreviations).
- `cities.js` - generated city-to-timezone aliases.
- `sw.js`, `manifest.webmanifest`, icons - PWA shell.

All paths are relative, so the site works from any sub-path on a static host.

## Local preview

Serve the folder with any static server, for example:

```
python3 -m http.server 8731
```

Then open http://localhost:8731/index.html

## License

See [LICENSE](LICENSE).
