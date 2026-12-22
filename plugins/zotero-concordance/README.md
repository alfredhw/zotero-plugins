# Zotero Concordance

A keyword-in-context concordance and a words-over-time chart for the full text of your Zotero items, in a Zotero tab. Works in Zotero 11 and Zotero 10.

## Installing

Download it from [the plugins page](https://alfredhw.github.io/zotero-plugins/), which has the steps. Zotero keeps it up to date after that.

## Opening it

- **Right-click items → Open in Concordance** reads just those items.
- **Right-click a collection → Open in Concordance** reads the collection. It includes subcollections if Zotero's *Show Items from Subcollections* setting is on.
- **View → Concordance** reads whatever the items list is showing (a collection, a saved search, a filtered list).

There is one Concordance tab per window. Opening it again on other items points the same tab at them and keeps your search. In the tab:

- **Switch to items in library** reads whatever the library's items list is showing now, and keeps your search.
- **Reload** reads the same items again. Use it after OCR, indexing, or a change to the cleaning settings. A tab opened on a collection also picks up items added to the collection since. A tab opened on selected items, or from View → Concordance, keeps the same list of items.

Hover over either button to see exactly what it will read.

## Searching

| Type | Finds |
|---|---|
| `river` | the word, in any case |
| `river*` | words starting with "river" (and lists the forms it found) |
| `flood plain` | the phrase, even across line and page breaks |
| `river, mill` | two searches, each with its own line on the chart and its own color |
| `/rive[rn]s?/` | a regular expression |

Up to six searches can be compared at once. **Options** has *Match case* and the context width.

Before you search, the tab lists the most frequent words in the documents (common English words left out), as a place to start.

## What you see

- **Over time:** how often each search appears, by year of publication. Show it per 10,000 words (the default, so years with more text don't look busier), as raw hits, or as the % of documents that use it at least once. Grouping is automatic (up to about 40 periods) or by 1, 5, 10, 25 or 50 years. Grey bars show how much text the corpus has in each period, so thin years are visible. Hover a period for the figures. Click a period to see only its lines (click again to clear).
- **Lines:** every hit with its context, a short source label, and the PDF page. Sort by document date, by the word before, by the word after, or by the matched word. Sorting by the word before or after is the classic way to read a concordance for patterns.
  - **Click** a line to open the PDF at that page.
  - **⌘/Ctrl-click** a line to show the item in your library.
  - **↑ ↓** move through the lines and **Enter** opens the selected one.
  - **/** jumps to the search box.
- **Documents:** the documents with hits, with counts and the rate per 10,000 words. Click one to see only its lines.
- **Export:** every line as CSV (with a `zotero://` link to each item and an open-at-page link for PDFs), or the chart as SVG.

## Where the text comes from

The text comes from **zotero-text-layer.js**, the same engine Zotero to Voyant uses:

- It reads the text Zotero has already extracted for each item. One attachment per item: PDF, then EPUB, then HTML, then TXT.
- It indexes items Zotero hasn't indexed yet, and re-indexes PDFs that Zotero only indexed partly (because of its page limit).
- It removes JSTOR cover pages and footers, running headers, page-number lines, ligatures, words broken across lines, and trailing reference lists.
- Page breaks are kept, so each hit knows its PDF page. Page numbers are PDF page numbers (the first page of the file is 1), not the numbers printed on the page.
- Items without text, such as scans without OCR or files not on this computer, are listed in the tab with the reason.

## Settings

**Zotero Settings → Concordance** has the most items to read at once and the cleaning steps. Turn off *The reference list at the end* to search references too. The chart and line settings you choose in the tab are remembered.

## Building

```
python3 tools/plugins.py build zotero-concordance      # from the top of the repository; writes to dist/
```

## Developing

- `bootstrap.js`: Zotero integration (menus, tab, reading the text, opening PDFs). It follows the same patterns as Zotero Timeline.
- `content/concordance.{html,js,css}`: the page, which runs in an iframe.
- `content/engine.js`: search, keyword in context, sorting and over-time grouping. Plain JavaScript, tested in Node.
- `zotero-text-layer.js`: shared with Zotero to Voyant. Keep the two copies the same.
- `content/test.html`: a harness with a made-up corpus and a fake Zotero. Run `python3 -m http.server` in `content/` and open `test.html`. It is not included in the .xpi.

Tests (Node 18+, Python 3):

```
node tests/test-engine.js
node tests/test-text-layer.js
node tests/test-bootstrap-mock.js
```

## Version history

- 1.1.0 (2026-12-22): settings are in Zotero Settings → Concordance instead of the Config Editor. Updates now come from the shared plugins page.
- 1.0.2 (2026-12-22): works in Zotero 11, including its extra windows and library tabs, and uses the script loading that Zotero is moving to.
- 1.0.1 (2026-12-06): "Use library view" renamed "Switch to items in library"; both buttons explain on hover what they will read.
- 1.0.0 (2026-12-06): first version.
