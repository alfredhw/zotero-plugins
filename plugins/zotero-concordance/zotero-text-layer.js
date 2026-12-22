/*
 * Zotero Text Layer
 * -----------------
 * Shared engine for Alfred's Zotero text-analysis plugins.
 *
 * It turns a Zotero selection into a list of clean, metadata-rich documents:
 *   1. pick the best attachment for each item (PDF > EPUB > HTML > TXT),
 *   2. read the text Zotero has already extracted (.zotero-ft-cache),
 *      indexing or re-indexing first when the index is missing or partial,
 *   3. clean it (JSTOR cover pages and footers, page numbers, running
 *      headers, broken hyphenation, ligatures, reference lists),
 *   4. attach metadata (title, creators, date, publication, tags, a
 *      zotero:// link back to the item) and a record of what was cleaned.
 *
 * The first half of this file is plain JavaScript with no Zotero calls, so it
 * can be tested outside Zotero (see tests/). The second half needs Zotero.
 *
 * Load it from a plugin's bootstrap.js with:
 *   Services.scriptloader.loadSubScriptWithOptions(rootURI + "zotero-text-layer.js",
 *       { target: globalThis, allowUnsafeURL: true });
 */

var ZoteroTextLayer = {
    VERSION: "0.2.0",

    // ------------------------------------------------------------------
    // Pure text functions (no Zotero needed)
    // ------------------------------------------------------------------

    DEFAULT_CLEANING: {
        jstor: true,           // JSTOR cover page + "This content downloaded from..." footers
        ligatures: true,       // ﬁ ﬂ ﬀ ... -> fi fl ff, and soft hyphens removed
        pageNumbers: true,     // lines that are only a page number
        runningHeaders: true,  // short lines that repeat through the document
        dehyphenate: true,     // "infor-\nmation" -> "information"
        references: true       // cut a trailing References / Bibliography / Works Cited section
    },

    LIGATURES: {
        "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi",
        "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st"
    },

    REFERENCE_HEADINGS: /^[ \t]*(?:\d+\.?[ \t]+)?(references|reference list|references cited|bibliography|select bibliography|works cited|literature cited|sources cited)[ \t]*:?[ \t]*$/gim,

    /**
     * Clean extracted text. Returns { text, report } where report records
     * what each step removed, so the cleaning can be shown and checked.
     *
     * Zotero separates PDF pages with a form feed (\f). With
     * options.keepPageBreaks the cleaned text keeps one "\f" line per page
     * break, so positions can be mapped back to pages; otherwise page breaks
     * become blank lines.
     */
    cleanText(raw, options) {
        const opts = Object.assign({}, this.DEFAULT_CLEANING, options || {});
        let text = String(raw || "");
        const report = {
            charsBefore: text.length,
            jstorCover: false,
            jstorFooterLines: 0,
            ligatures: 0,
            pageNumberLines: 0,
            runningHeaderLines: 0,
            hyphenJoins: 0,
            referencesCut: 0,
            charsAfter: 0
        };

        // Put each page break on a line of its own so line-based steps never remove it.
        text = text.replace(/\r\n?/g, "\n").replace(/\f/g, "\n\f\n");

        if (opts.ligatures) {
            text = text.replace(/[ﬀ-ﬆ]/g, (m) => {
                report.ligatures++;
                return this.LIGATURES[m];
            });
            text = text.replace(/­/g, "");
        }

        if (opts.jstor) {
            const r = this._stripJstor(text);
            text = r.text;
            report.jstorCover = r.cover;
            report.jstorFooterLines = r.footerLines;
        }

        if (opts.pageNumbers) {
            text = text.replace(/^[ \t]*(?:[\[(]?\d{1,4}[\])]?|[-–—][ \t]*\d{1,4}[ \t]*[-–—])[ \t]*$/gm, () => {
                report.pageNumberLines++;
                return "";
            });
        }

        if (opts.runningHeaders) {
            const r = this._stripRepeatedLines(text);
            text = r.text;
            report.runningHeaderLines = r.removed;
        }

        if (opts.dehyphenate) {
            text = text.replace(/(\p{L})-\n[ \t]*\n?[ \t]*(\p{Ll})/gu, (m, a, b) => {
                report.hyphenJoins++;
                return a + b;
            });
        }

        if (opts.references) {
            const r = this._cutReferences(text);
            text = r.text;
            report.referencesCut = r.cut;
        }

        text = text
            .replace(/[ \t]+\n/g, "\n")
            .replace(/\n{3,}/g, "\n\n");
        text = opts.keepPageBreaks
            ? text.replace(/[ \t\n]*\f[ \t\n]*/g, "\n\f\n").replace(/^[ \t\n]+|[ \t\n]+$/g, "")
            : text.replace(/[ \t\n]*\f[ \t\n]*/g, "\n\n").trim();

        report.charsAfter = text.length;
        return { text, report };
    },

    _stripJstor(text) {
        let cover = false;
        let footerLines = 0;
        // Look for the cover page only on the first page (before the first page break).
        const firstBreak = text.indexOf("\f");
        const head = text.slice(0, firstBreak > 0 ? Math.min(firstBreak, 8000) : 8000);
        if (/JSTOR is a not-for-profit service|Your use of the JSTOR archive/i.test(head)) {
            // The cover page ends with the last of these markers in the first few thousand characters.
            const markers = [
                /collaborating with JSTOR to digitize[\s\S]*?(?:\n[ \t]*\n|\n(?=This content downloaded)|$)/gi,
                /Terms (?:&|and) Conditions of Use[\s\S]{0,400}?(?:about\.jstor\.org\/terms|terms\.jsp)\S*/gi,
                /contact support@jstor\.org\.?/gi,
                /http:\/\/www\.jstor\.org\/?\s*$/gim
            ];
            let end = -1;
            for (const re of markers) {
                let m;
                while ((m = re.exec(head)) !== null) {
                    end = Math.max(end, m.index + m[0].length);
                    if (m[0].length === 0) re.lastIndex++;
                }
            }
            if (end > 0) {
                text = text.slice(end);
                cover = true;
            }
        }
        // Per-page footers, current and older JSTOR styles.
        text = text.replace(/^[ \t]*(?:This content downloaded from .*|All use subject to (?:https?:\/\/)?(?:about\.)?jstor\.org\/terms.*|All use subject to JSTOR Terms and Conditions.*|https?:\/\/www\.jstor\.org[ \t]*)$/gim, () => {
            footerLines++;
            return "";
        });
        return { text, cover, footerLines };
    },

    _normalizeLine(line) {
        // Page numbers move around running heads ("346 JOURNAL" / "JOURNAL 347"), so drop digits
        // and the punctuation at the edges before comparing lines.
        return line.toLowerCase()
            .replace(/\d+/g, " ")
            .replace(/\s+/g, " ")
            .replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "")
            .concat(/:\s*$/.test(line) ? ":" : "");
    },

    /** Remove short lines that recur through a document: running heads, journal names, footers. */
    _stripRepeatedLines(text, minRepeats = 3) {
        const lines = text.split("\n");
        const counts = new Map();
        for (const line of lines) {
            const key = this._normalizeLine(line);
            if (!this._isHeaderCandidate(key)) continue;
            counts.set(key, (counts.get(key) || 0) + 1);
        }
        let removed = 0;
        const kept = lines.filter((line) => {
            const key = this._normalizeLine(line);
            if (this._isHeaderCandidate(key) && counts.get(key) >= minRepeats) {
                removed++;
                return false;
            }
            return true;
        });
        return { text: kept.join("\n"), removed };
    },

    _isHeaderCandidate(key) {
        if (key.length < 3 || key.length > 120) return false;
        const words = key.split(" ").length;
        if (words > 15) return false;
        // Never treat a line that is only punctuation or only a number as a header here.
        if (!/\p{L}/u.test(key)) return false;
        // Speaker labels in transcripts ("SMITH:") repeat too, but they are content.
        if (/:$/.test(key)) return false;
        return true;
    },

    /** Cut a reference list that starts in the second half of the document. */
    _cutReferences(text) {
        const re = new RegExp(this.REFERENCE_HEADINGS.source, "gim");
        let last = null;
        let m;
        while ((m = re.exec(text)) !== null) last = m;
        if (last && last.index > text.length * 0.5) {
            const cut = text.length - last.index;
            return { text: text.slice(0, last.index), cut };
        }
        return { text, cut: 0 };
    },

    /** One-line summary of a cleaning report, for logs and Voyant metadata. */
    summarizeReport(report) {
        if (!report) return "";
        const parts = [];
        if (report.jstorCover) parts.push("JSTOR cover page removed");
        if (report.jstorFooterLines) parts.push(report.jstorFooterLines + " JSTOR footer lines");
        if (report.pageNumberLines) parts.push(report.pageNumberLines + " page-number lines");
        if (report.runningHeaderLines) parts.push(report.runningHeaderLines + " running-header lines");
        if (report.hyphenJoins) parts.push(report.hyphenJoins + " hyphenated words rejoined");
        if (report.ligatures) parts.push(report.ligatures + " ligatures expanded");
        if (report.referencesCut) parts.push("reference list cut (" + report.referencesCut + " chars)");
        const pct = report.charsBefore
            ? Math.max(0, Math.round(100 * (report.charsBefore - report.charsAfter) / report.charsBefore))
            : 0;
        parts.push(pct + "% of characters removed");
        return parts.join("; ");
    },

    /** Drop characters XML 1.0 does not allow (PDF text often contains them). */
    sanitizeForXml(s) {
        return String(s == null ? "" : s)
            .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
            .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
    },

    escapeXml(s) {
        return this.sanitizeForXml(s)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    },

    /** Build "YYYY", "YYYY-MM" or "YYYY-MM-DD" from {year, month (0-based), day}. */
    pubDateFromParts(parts) {
        if (!parts || parts.year === undefined || parts.year === null || parts.year === "") return "";
        const y = parseInt(parts.year, 10);
        if (isNaN(y)) return "";
        let out = String(y).padStart(4, "0");
        if (parts.month !== undefined && parts.month !== null && parts.month !== "") {
            out += "-" + String(parseInt(parts.month, 10) + 1).padStart(2, "0");
            if (parts.day) out += "-" + String(parseInt(parts.day, 10)).padStart(2, "0");
        }
        return out;
    },

    formatCreator(c) {
        if (!c) return "";
        if (c.name) return c.name;
        if (c.fieldMode === 1) return c.lastName || "";
        return [c.lastName, c.firstName].filter(Boolean).join(", ");
    },

    slug(s, max = 50) {
        const out = String(s || "document")
            .normalize("NFKD")
            .replace(/[̀-ͯ]/g, "")
            .replace(/[^A-Za-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, max)
            .replace(/-+$/g, "");
        return out || "document";
    },

    /** Keys of the "extras" written into each XML document. */
    EXTRA_KEYS: ["publication", "itemType", "doi", "url", "zoteroUri", "textSource", "cleaning"],

    /**
     * Serialize one document as a small XML file that Voyant (and anything
     * else with an XPath engine) can read.
     */
    buildDocXML(doc) {
        const e = (s) => this.escapeXml(s);
        const lines = ['<?xml version="1.0" encoding="UTF-8"?>', "<doc>", "<meta>"];
        lines.push("<title>" + e(doc.title) + "</title>");
        for (const a of doc.authors || []) lines.push("<author>" + e(a) + "</author>");
        if (doc.pubDate) lines.push("<pubDate>" + e(doc.pubDate) + "</pubDate>");
        if (doc.collection) lines.push("<collection>" + e(doc.collection) + "</collection>");
        for (const k of doc.keywords || []) lines.push("<keyword>" + e(k) + "</keyword>");
        const extras = doc.extras || {};
        for (const key of this.EXTRA_KEYS) {
            if (extras[key]) lines.push("<" + key + ">" + e(extras[key]) + "</" + key + ">");
        }
        lines.push("</meta>");
        lines.push("<text>" + e(doc.text) + "</text>");
        lines.push("</doc>");
        return lines.join("\n");
    },

    /** XPaths matching buildDocXML(), keyed by Voyant's parameter names. */
    voyantXmlParams(includeMetadata = true) {
        const p = {
            inputFormat: "XML",
            xmlContentXpath: "/doc/text",
            xmlTitleXpath: "/doc/meta/title"
        };
        if (includeMetadata) {
            p.xmlAuthorXpath = "/doc/meta/author";
            p.xmlPubDateXpath = "/doc/meta/pubDate";
            p.xmlCollectionXpath = "/doc/meta/collection";
            p.xmlKeywordXpath = "/doc/meta/keyword";
            p.xmlExtraMetadataXpath = this.EXTRA_KEYS
                .map((k) => k + "=/doc/meta/" + k)
                .join("\n");
        }
        return p;
    },

    /** Stable sort of documents by "pubDate", "title", "author" or "none". */
    sortDocuments(docs, by) {
        const key = {
            pubDate: (d) => d.pubDate || "9999",
            title: (d) => (d.title || "").toLowerCase(),
            author: (d) => ((d.authors && d.authors[0]) || "").toLowerCase()
        }[by];
        if (!key) return docs.slice();
        return docs
            .map((d, i) => ({ d, i }))
            .sort((a, b) => {
                const ka = key(a.d), kb = key(b.d);
                return ka < kb ? -1 : ka > kb ? 1 : a.i - b.i;
            })
            .map((x) => x.d);
    },

    // ------------------------------------------------------------------
    // Zotero functions
    // ------------------------------------------------------------------

    /** Attachment types, best first, when an item has more than one. */
    ATTACHMENT_PREFERENCE: [
        "application/pdf",
        "application/epub+zip",
        "text/html",
        "application/xhtml+xml",
        "text/plain"
    ],

    isSupportedAttachment(att) {
        if (!att || !att.isAttachment()) return false;
        if (att.attachmentLinkMode === Zotero.Attachments.LINK_MODE_LINKED_URL) return false;
        return this.ATTACHMENT_PREFERENCE.includes(att.attachmentContentType);
    },

    /**
     * Turn a selection (regular items and/or attachments) into
     * [{ parent, attachment }] pairs, at most one per regular item when onePerItem.
     */
    async resolveAttachments(items, { onePerItem = true } = {}) {
        const out = [];
        const seen = new Set();
        const rank = (a) => this.ATTACHMENT_PREFERENCE.indexOf(a.attachmentContentType);
        for (const item of items) {
            if (item.isAttachment()) {
                if (seen.has(item.id) || !this.isSupportedAttachment(item)) continue;
                if (onePerItem && item.parentItemID && seen.has("parent:" + item.parentItemID)) continue;
                seen.add(item.id);
                if (item.parentItemID) seen.add("parent:" + item.parentItemID);
                out.push({ parent: item.parentItem || null, attachment: item });
            }
            else if (item.isRegularItem()) {
                if (seen.has("parent:" + item.id)) continue;
                const atts = (await Zotero.Items.getAsync(item.getAttachments()))
                    .filter((a) => this.isSupportedAttachment(a))
                    .sort((a, b) => rank(a) - rank(b));
                const chosen = onePerItem ? atts.slice(0, 1) : atts;
                for (const a of chosen) {
                    if (seen.has(a.id)) continue;
                    seen.add(a.id);
                    out.push({ parent: item, attachment: a });
                }
                if (chosen.length) seen.add("parent:" + item.id);
            }
        }
        return out;
    },

    /**
     * Get an attachment's text, preferring Zotero's own extracted text.
     * Returns { text, source, note } or { text: "", reason }.
     */
    async getAttachmentText(att, { win = null, indexIfNeeded = true, reindexPartial = true } = {}) {
        const FT = Zotero.Fulltext;
        const ct = att.attachmentContentType;
        const path = await att.getFilePathAsync();
        let note = "";

        if (FT.isCachedMIMEType(ct)) {
            let state = null;
            try { state = await FT.getIndexedState(att); }
            catch (e) { Zotero.debug("[ZoteroTextLayer] getIndexedState failed: " + e); }

            const needsIndex = state === FT.INDEX_STATE_UNINDEXED || state === FT.INDEX_STATE_QUEUED;
            const partial = state === FT.INDEX_STATE_PARTIAL;
            if (path && ((indexIfNeeded && needsIndex) || (reindexPartial && partial))) {
                try {
                    await FT.indexItems([att.id], { complete: true, ignoreErrors: true });
                    note = partial ? "re-indexed in full (Zotero's index stopped at its page limit)" : "indexed now";
                }
                catch (e) {
                    Zotero.debug("[ZoteroTextLayer] indexing failed for " + att.key + ": " + e);
                }
            }
            else if (partial) {
                note = "partial text (Zotero's index stopped at its page limit)";
            }

            const cachePath = FT.getItemCacheFile(att).path;
            if (await IOUtils.exists(cachePath)) {
                const text = await Zotero.File.getContentsAsync(cachePath);
                if (text && text.trim()) return { text, source: "zotero-fulltext-cache", note };
            }

            if (path && win && (ct === "text/html" || ct === "application/xhtml+xml")) {
                const html = await Zotero.File.getContentsAsync(path, att.attachmentCharset);
                const doc = new win.DOMParser().parseFromString(html, "text/html");
                for (const el of doc.querySelectorAll("script, style, noscript")) el.remove();
                const text = (doc.body && doc.body.textContent) || "";
                if (text.trim()) return { text, source: "html-file", note };
            }

            return {
                text: "",
                reason: path ? "no extractable text; perhaps a scan without OCR" : "file is not on this computer"
            };
        }

        if (!path) return { text: "", reason: "file is not on this computer" };
        const text = await Zotero.File.getContentsAsync(path, att.attachmentCharset);
        if (!text || !text.trim()) return { text: "", reason: "file is empty" };
        return { text, source: "text-file", note };
    },

    _field(item, name) {
        try { return item.getField(name) || ""; }
        catch (e) { return ""; }
    },

    zoteroUri(item) {
        let prefix = "library";
        try { prefix = Zotero.API.getLibraryPrefix(item.libraryID); }
        catch (e) { /* personal library */ }
        return "zotero://select/" + prefix + "/items/" + item.key;
    },

    /** Metadata for one document, from the parent item when there is one. */
    itemMetadata(parent, att) {
        const src = parent || att;
        const title = this._field(src, "title") || att.attachmentFilename || "Untitled";

        let authors = [];
        if (parent) {
            const creators = parent.getCreators();
            let primaryID = null;
            try { primaryID = Zotero.CreatorTypes.getPrimaryIDForType(parent.itemTypeID); }
            catch (e) { /* ignore */ }
            const primary = creators.filter((c) => c.creatorTypeID === primaryID);
            authors = (primary.length ? primary : creators).map((c) => this.formatCreator(c)).filter(Boolean);
        }

        let pubDate = "";
        const dateStr = this._field(src, "date");
        if (dateStr) {
            try { pubDate = this.pubDateFromParts(Zotero.Date.strToDate(dateStr)); }
            catch (e) { /* leave blank */ }
        }

        const publication = this._field(src, "publicationTitle")
            || this._field(src, "bookTitle")
            || this._field(src, "websiteTitle")
            || this._field(src, "publisher");

        let itemType = "";
        try { itemType = Zotero.ItemTypes.getName(src.itemTypeID); }
        catch (e) { /* ignore */ }

        return {
            title,
            authors,
            pubDate,
            keywords: src.getTags().map((t) => t.tag),
            extras: {
                publication,
                itemType,
                doi: this._field(src, "DOI"),
                url: this._field(src, "url"),
                zoteroUri: this.zoteroUri(src)
            }
        };
    },

    /**
     * The main entry point: selection in, documents out.
     *
     * options: { win, onePerItem, cleaning, collection, indexIfNeeded, reindexPartial, keepPageBreaks }
     * onProgress(done, total, title) is called as each attachment is read.
     *
     * Returns { docs: [...], skipped: [{ title, reason }] } where each doc is
     * { title, authors, pubDate, year, collection, keywords, extras, text, report, note,
     *   itemID, attachmentID, attachmentType }.
     */
    async collectDocuments(items, options = {}, onProgress = null) {
        const pairs = await this.resolveAttachments(items, { onePerItem: options.onePerItem !== false });
        const docs = [];
        const skipped = [];
        let done = 0;
        for (const { parent, attachment } of pairs) {
            const meta = this.itemMetadata(parent, attachment);
            if (onProgress) onProgress(done, pairs.length, meta.title);
            let got;
            try {
                got = await this.getAttachmentText(attachment, {
                    win: options.win,
                    indexIfNeeded: options.indexIfNeeded !== false,
                    reindexPartial: options.reindexPartial !== false
                });
            }
            catch (e) {
                got = { text: "", reason: "could not read file (" + e.message + ")" };
            }
            done++;
            if (!got.text) {
                skipped.push({ title: meta.title, reason: got.reason });
                continue;
            }
            const { text, report } = this.cleanText(got.text,
                Object.assign({}, options.cleaning, { keepPageBreaks: !!options.keepPageBreaks }));
            if (!text) {
                skipped.push({ title: meta.title, reason: "nothing left after cleaning" });
                continue;
            }
            meta.extras.textSource = got.source + (got.note ? "; " + got.note : "");
            meta.extras.cleaning = this.summarizeReport(report);
            docs.push(Object.assign(meta, {
                collection: options.collection || "",
                text,
                report,
                note: got.note,
                year: meta.pubDate ? parseInt(meta.pubDate, 10) : null,
                itemID: (parent || attachment).id,
                attachmentID: attachment.id,
                attachmentType: attachment.attachmentContentType
            }));
        }
        if (onProgress) onProgress(done, pairs.length, "");
        return { docs, skipped, attachmentsFound: pairs.length };
    }
};

if (typeof module !== "undefined" && module.exports) {
    module.exports = ZoteroTextLayer;
}
