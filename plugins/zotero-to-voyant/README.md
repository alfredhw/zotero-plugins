# Zotero to Voyant Tools Plugin

A Zotero plugin (for Zotero 11 and Zotero 10) that sends the text of items in your Zotero library to [Voyant Tools](https://voyant-tools.org/) as a ready-made corpus.

## What it does

Select items, right-click, and choose **Send to Voyant Tools**. The plugin:

1. **Uses the text Zotero already extracted.** It reads Zotero's full-text index (the `.zotero-ft-cache` file next to each attachment) instead of uploading whole PDFs, so uploads are small. Items Zotero hasn't indexed yet are indexed first. If Zotero indexed only the first part of a long PDF (it stops at a page limit), the item is re-indexed in full.
2. **Cleans that text** before sending it:
   - JSTOR cover pages and the "This content downloaded from…" footer on every page
   - lines that contain only a page number
   - running headers and footers (short lines that repeat through the document)
   - words broken by a hyphen at the end of a line ("infor-/mation")
   - ligature characters (ﬁ, ﬂ) and soft hyphens
   - a trailing References / Bibliography / Works Cited section
3. **Sends each item's metadata** with its text: title, authors, date, collection, tags, publication, DOI, URL, a `zotero://` link back to the item, and a note of what cleaning removed. Documents show up in Voyant under their real titles and **in order of publication date**, so Trends shows change over time.
4. **Uses one attachment per item** (PDF, then EPUB, then HTML snapshot, then TXT), so a PDF and its web snapshot aren't counted twice.

The corpus is titled after the collection you're in. When it opens, a progress note in Zotero says how much text was removed and which items were skipped and why (for example, a scanned PDF with no OCR text).

Supported attachments: PDF, EPUB, HTML, and plain text.

## Installing

Download it from [the plugins page](https://alfredhw.github.io/zotero-plugins/), which has the steps. Zotero keeps it up to date after that.

## Where your texts go

Sending uploads the text of the selected items, with their authors, titles, dates and tags, to a Voyant server. The default, voyant-tools.org, is a public server run by other people, and anyone who has the link to a corpus can open it. The plugin says so and asks before each upload, until you tell it not to.

Many licensed e-journal and e-book texts may not be uploaded to other services. For those, and for anything confidential, run [VoyantServer](https://github.com/voyanttools/VoyantServer) on your own computer and enter its address (usually `http://127.0.0.1:8888/`) in the settings.

## Settings

**Zotero Settings → Voyant** has:

- the Voyant server, and whether to ask before uploading
- whether to send cleaned text or the original files, and in what order
- whether to include authors, dates, tags and publication. Without them, only titles are sent.
- one file per item, and reading long PDFs in full first
- which parts to remove from the text

## In Voyant

Each document carries its metadata. You can see it in Voyant's Documents and Summary tools, and through the API:

```
https://voyant-tools.org/trombone?tool=corpus.DocumentsMetadata&corpus=CORPUS_ID
```

Extra fields are named `extra.publication`, `extra.doi`, `extra.zoteroUri`, `extra.textSource` and `extra.cleaning`.

## How it works

- `zotero-text-layer.js` is a shared engine: Zotero selection in, clean documents with metadata out. The same file is used by the Zotero Concordance plugin; keep the two copies the same.
- `bootstrap.js` is the Voyant plugin. It wraps each document in a small XML file (`/doc/meta/...`, `/doc/text`) and posts the files to Voyant's `trombone` API with the XPath settings that map those elements to Voyant's title, author, date, collection and keyword fields. Voyant replies with a corpus ID, and the plugin opens that corpus in your browser.

## Building

```
python3 tools/plugins.py build zotero-to-voyant      # from the top of the repository; writes to dist/
```

## Tests

The tests need Node 18+ and Python 3, and the integration test needs internet access:

```bash
node tests/test-text-layer.js        # cleaning, XML, dates, sorting
node tests/test-integration-mock.js  # runs bootstrap.js against a mocked Zotero and the live Voyant server
```

## Troubleshooting

**"No supported attachments found"** — select items that have PDF, EPUB, HTML or TXT attachments (not links to web pages).

**An item was skipped as "no extractable text"** — the PDF is probably a scan without OCR. Run OCR on it, or choose *Send: The original files* in the settings.

**Something else** — Help → Debug Output Logging → Enable, try again, then View Output and look for lines tagged `[Zotero-to-Voyant]`. Each document's text source and cleaning steps are logged.

## Version history

- 1.2.0 (2026-12-22) — Says where the text is going and asks before uploading it. Settings are in Zotero Settings → Voyant instead of the Config Editor. Turning the plugin off and on again works without restarting Zotero. Updates now come from the shared plugins page.
- 1.1.2 (2026-12-22) — Works in Zotero 11, including its extra windows and library tabs. Menus now use Zotero's own menu system. Sending with several collections selected no longer fails. Needs Zotero 10 or later; 1.1.1 still works in Zotero 7 to 10.
- 1.1.1 (2026-12-06) — Shared text engine 0.2: fixes a case where an older JSTOR PDF's cover-page removal could also remove the first page of the article.
- 1.1.0 (2026-12-06) — Sends Zotero's extracted text instead of PDFs, with cleaning and full metadata; documents ordered by date; corpus titled after the collection; EPUB support; one attachment per item; error messages now actually appear; preferences are read.
- 1.0.1 — Zotero 10 compatibility.
- 1.0.0 (2025-06-15) — Initial release.

## License

MIT. See [LICENSE](../../LICENSE).
