# Zotero Timeline

An interactive timeline of your Zotero items, for Zotero 11 and Zotero 10. It opens in its own tab or docks under the items list.

## Installing

Download it from [the plugins page](https://alfredhw.github.io/zotero-plugins/), which has the steps. Zotero keeps it up to date after that.

## Opening it

- **View → Timeline** opens a Timeline tab that follows the library view: the selected collection or saved search, plus any quick search or tag filter. With several library tabs open, it follows the one you used last.
- **View → Show Timeline Under Items** docks it below the items list. Clicking an item there selects it in the library, and selecting in the library highlights it on the timeline. The dock reopens on its own next time you start Zotero. In Zotero 11 each library tab gets its own dock, showing that tab's items.
- **Right-click items → Show in Timeline** opens a tab pinned to just those items.
- **Right-click a collection → Open in Timeline** opens a tab pinned to that collection. It includes subcollections if Zotero's *Show Items from Subcollections* setting is on.
- The **Open in Tab / Dock Below Items** button in the timeline switches between the two.

## In the timeline

- **Click:** show details (tab) or select in library (dock). **Double-click:** open the PDF or link. **Right-click:** Show in Library, Open, Add Tag… (adding a tag can be undone with Edit → Undo).
- **Date:** Published, Original, or Added to Zotero. "Original" uses Zotero's Original Date field, or a line like `original-date: 1274` in Extra. Items without one fall back to their published date and are drawn faded.
- **Tags:** filters to items with any of the chosen tags, and marks each item with a colored dot per tag.
- **Keys:** ← → step through items in time, Enter opens, F fits the view, / jumps to the filter box, + / − zoom, Esc clears.
- **Export:** SVG or PNG of the current view, or a standalone HTML page with the current filtered set. The HTML page works offline in any browser.
- The timeline updates live as items, tags and collections change.

## Dates it understands

- Exact and partial dates: `1985`, `1985-03-12`, `March 1985`, `Spring 2020`.
- Uncertain dates, drawn with a dashed border: `c. 1305`, `ca. 1500`, `[1650?]`.
- BCE and early CE years: `375 BC`, `77 AD`, `0050`.
- Ranges, placed at the start year: `1274-1308`.
- Centuries, placed mid-century: `15th century`.

## Building

```
python3 tools/plugins.py build zotero-timeline      # from the top of the repository; writes to dist/
```

## Layout

- `bootstrap.js` — Zotero integration: menus, tab, dock, live updates, and the data bridge.
- `content/timeline.{html,js,css}` — the timeline page, which runs in an iframe.
- `content/vendor/` — vis-timeline 7.7.3 (Apache-2.0 / MIT), bundled so it works offline.
- `locale/en-US/zotero-timeline.ftl` — menu labels.

## Version history

- 2.1.1 (2026-12-22): updates now come from the shared plugins page.
- 2.1.0 (2026-12-22): works in Zotero 11, with its multiple windows and library tabs; Reopen Closed Tab brings the timeline back.
- 2.0.0 (2026-12-06): opens in its own Zotero tab or docked under the items list.
