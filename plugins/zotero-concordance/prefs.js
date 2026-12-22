// Default preferences for Zotero Concordance.
// Change them in Zotero: Settings → Concordance.

// Most items read at once (a large library view is cut off here, with a notice).
pref("extensions.zotero-concordance.maxItems", 2000);

// Use only the best attachment per item (PDF > EPUB > HTML > TXT).
pref("extensions.zotero-concordance.onePerItem", true);

// If Zotero indexed only part of a long PDF (its page limit), re-index it in full first.
pref("extensions.zotero-concordance.reindexPartial", true);

// Cleaning steps, as in Zotero to Voyant. Turn off clean.references to search reference lists too.
pref("extensions.zotero-concordance.clean.jstor", true);
pref("extensions.zotero-concordance.clean.ligatures", true);
pref("extensions.zotero-concordance.clean.pageNumbers", true);
pref("extensions.zotero-concordance.clean.runningHeaders", true);
pref("extensions.zotero-concordance.clean.dehyphenate", true);
pref("extensions.zotero-concordance.clean.references", true);

// Remembered from the concordance tab itself.
pref("extensions.zotero-concordance.measure", "per10k");
pref("extensions.zotero-concordance.bucket", "auto");
pref("extensions.zotero-concordance.width", "60");
pref("extensions.zotero-concordance.sort", "doc");
pref("extensions.zotero-concordance.caseSensitive", false);
