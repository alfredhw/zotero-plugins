// Default preferences for Zotero to Voyant.
// Change them in Zotero: Settings → Voyant.

// Voyant server. Point this at a local VoyantServer (e.g. "http://127.0.0.1:8888/")
// to keep licensed texts on your own computer.
pref("extensions.zotero-to-voyant.voyantUrl", "https://voyant-tools.org/");

// Say where the text is going, and ask, before sending it to a server on another computer.
pref("extensions.zotero-to-voyant.confirmUpload", true);

// "text": send Zotero's extracted text, cleaned, with metadata (1.1 default).
// "files": send the original PDF/HTML/TXT files, as version 1.0 did.
pref("extensions.zotero-to-voyant.sendMode", "text");

// Send title, creators, date, publication, tags and a zotero:// link with each document.
pref("extensions.zotero-to-voyant.includeMetadata", true);

// Document order in Voyant: "pubDate", "title", "author", or "none" (selection order).
pref("extensions.zotero-to-voyant.sortBy", "pubDate");

// Use only the best attachment per item (PDF > EPUB > HTML > TXT), so a PDF and its
// web snapshot are not counted twice.
pref("extensions.zotero-to-voyant.onePerItem", true);

// If Zotero indexed only part of a long PDF (its page limit), re-index it in full first.
pref("extensions.zotero-to-voyant.reindexPartial", true);

// Cleaning steps.
pref("extensions.zotero-to-voyant.clean.jstor", true);
pref("extensions.zotero-to-voyant.clean.ligatures", true);
pref("extensions.zotero-to-voyant.clean.pageNumbers", true);
pref("extensions.zotero-to-voyant.clean.runningHeaders", true);
pref("extensions.zotero-to-voyant.clean.dehyphenate", true);
pref("extensions.zotero-to-voyant.clean.references", true);
