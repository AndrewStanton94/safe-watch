# Safe Watch

A Chrome extension that warns you about content triggers before you watch, powered by the [Does the Dog Die](https://www.doesthedogdie.com) API.

## Features

- Detects the title of the content you're watching on Amazon Prime Video
- Looks up trigger information from the Does the Dog Die API
- Injects a dismissible overlay panel showing which of your selected triggers apply, with community vote percentages
- Dark, translucent overlay that doesn't obscure playback controls
- Options page with searchable, collapsible trigger categories
- API responses cached for 7 days to avoid redundant requests
- Patterns file updated daily from this repo — selector fixes ship without a full extension update

## Setup

1. Clone this repo or download as a ZIP
2. Open `chrome://extensions` in Chrome
3. Enable **Developer mode** (top right toggle)
4. Click **Load unpacked** and select the `safe-watch` folder
5. Get an API key from your [Does the Dog Die profile page](https://www.doesthedogdie.com)
6. Click the Safe Watch extension icon → **Settings** and paste in your API key
7. Visit a title on Amazon Prime Video to seed the trigger category list
8. Return to Settings to choose which trigger categories you want to be warned about

## How it works

### Architecture

```
manifest.json                  — Manifest V3 extension config
background/service-worker.js   — API calls, caching, message routing
content/content-script.js      — Title extraction, overlay injection
content/overlay.css            — Overlay styles (hardened against host page CSS)
options/options.html + .js     — API key, warning mode, trigger category prefs
popup/popup.html + .js         — Status display for the current tab
patterns/patterns.json         — Site selector patterns (also fetched remotely)
```

### Title extraction

For Amazon Prime Video, the extension tries in order:

1. **JSON-LD** — most stable, present on most detail pages
2. **DOM selectors** — from `patterns.json`, updateable without a release
3. **`<title>` tag** — fallback, strips "Watch … | Prime Video" formatting

### Trigger display

Triggers are shown with a colour-coded dot and community vote percentage:

- 🔴 Red — more than 60% of votes say yes
- 🟠 Amber — yes votes present but below 60%

For TV shows, a note is shown that percentages are aggregated across all seasons.

Spoiler-tagged triggers are hidden behind a reveal toggle.

### Warning modes

- **Alert only** — shows a single "this title contains N flagged triggers" notice, no specifics
- **Show specifics** — lists each matching trigger by name with its percentage

### Caching

| Data | Storage | TTL |
|------|---------|-----|
| API results (per title) | `chrome.storage.local` | 7 days |
| Topic metadata | `chrome.storage.local` | 7 days |
| Selector patterns | `chrome.storage.local` | 1 day |
| API key + preferences | `chrome.storage.sync` | Permanent |

The options page has a **Clear title cache** button if you need to force a fresh lookup.

## Supported sites

| Site | Status |
|------|--------|
| Amazon Prime Video (amazon.com) | ✅ MVP |
| Amazon Prime Video (amazon.co.uk) | ✅ MVP |
| Other sites | 🔜 v2 |

## Known limitations

- Trigger percentages for TV shows are aggregated across all seasons — per-episode data is not available from the API
- The topic category list is empty until you visit at least one title (there is no standalone topics endpoint)
- DOM selectors may need updating if Amazon changes their page structure — update `patterns/patterns.json` in this repo and the extension will pick up the change within 24 hours

## Contributing

Selector updates to `patterns/patterns.json` are especially welcome — if Amazon changes their markup and title detection breaks, a PR to that file is all that's needed.
