/*
 * Zotero to Voyant 1.1
 *
 * Sends the text of selected Zotero items to Voyant Tools as a corpus.
 * Version 1.1 sends Zotero's own extracted text, cleaned, with each item's
 * metadata (title, creators, date, publication, tags), so Voyant names and
 * orders the documents properly. The text work is done by the shared
 * engine in zotero-text-layer.js.
 *
 * Runs in Zotero 11 and Zotero 10. Menus go through Zotero.MenuManager, which
 * puts them in every main window and says which items were right-clicked.
 */

var ZoteroToVoyant = {
    id: null,
    version: null,
    rootURI: null,
    PREF_PREFIX: "extensions.zotero-to-voyant.",
    FTL_FILE: "zotero-to-voyant.ftl",

    log(msg) {
        Zotero.debug("[Zotero-to-Voyant] " + msg);
    },

    pref(name, fallback) {
        const value = Zotero.Prefs.get(this.PREF_PREFIX + name, true);
        return value === undefined ? fallback : value;
    },

    init({ id, version, rootURI }) {
        this.id = id;
        this.version = version;
        this.rootURI = rootURI;
        // Zotero 11's platform refuses to load scripts from inside an .xpi without allowUnsafeURL
        Services.scriptloader.loadSubScriptWithOptions(rootURI + "zotero-text-layer.js",
            { target: globalThis, allowUnsafeURL: true });
        this.log("Plugin initialized - version " + version + ", text layer " + ZoteroTextLayer.VERSION);
        Zotero.ZoteroToVoyant = this;
        this.registerMenus();
        Zotero.PreferencePanes.register({
            pluginID: this.id,
            id: "zotero-to-voyant-settings",
            src: this.rootURI + "preferences.xhtml",
            label: "Voyant",
            image: this.rootURI + "icon.png"
        }).catch((e) => Zotero.logError(e));
    },

    voyantBase() {
        let base = String(this.pref("voyantUrl", "https://voyant-tools.org/")).trim();
        if (!base.endsWith("/")) base += "/";
        return base;
    },

    cleaningOptions() {
        const o = {};
        for (const key of Object.keys(ZoteroTextLayer.DEFAULT_CLEANING)) {
            o[key] = this.pref("clean." + key, ZoteroTextLayer.DEFAULT_CLEANING[key]);
        }
        return o;
    },

    /** True if texts stay on this computer because Voyant runs here. */
    isLocalServer() {
        try {
            return /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(new URL(this.voyantBase()).hostname);
        }
        catch (e) {
            return false;
        }
    },

    /** Say where the text is going before it leaves this computer. */
    confirmUpload(win, count) {
        if (this.isLocalServer() || !this.pref("confirmUpload", true)) return true;
        const host = this.voyantBase().replace(/^https?:\/\//, "").replace(/\/$/, "");
        const prompt = Services.prompt;
        const dontAsk = { value: false };
        const choice = prompt.confirmEx(win, "Send to Voyant Tools",
            "The text of " + this.plural(count, "selected item") + " will be uploaded to " + host + ".\n\n"
            + "That server is run by other people, and anyone who has the link to your corpus can open it. "
            + "Don't send confidential texts, or licensed ones that you may not share.",
            prompt.BUTTON_POS_0 * prompt.BUTTON_TITLE_IS_STRING + prompt.BUTTON_POS_1 * prompt.BUTTON_TITLE_CANCEL,
            "Send", null, null, "Don't ask again", dontAsk);
        if (choice !== 0) return false;
        if (dontAsk.value) Zotero.Prefs.set(this.PREF_PREFIX + "confirmUpload", false, true);
        return true;
    },

    plural(n, word) {
        return n + " " + word + (n === 1 ? "" : "s");
    },

    /**
     * @param {Object} [options]
     * @param {Window} [options.win] Main window the command came from
     * @param {Zotero.Item[]} [options.items] Defaults to the items selected in that window
     * @param {Zotero.CollectionTreeRow[]} [options.rows] Rows selected in the collections pane
     */
    async sendToVoyant({ win = Zotero.getMainWindow(), items, rows } = {}) {
        this.log("sendToVoyant called");
        if (!win) return;

        let progressWin = null;
        try {
            const pane = win.ZoteroPane;
            // A Zotero 11 window may have no library tab open, and then nothing is selected
            if (!items) items = pane && pane.itemsView ? pane.getSelectedItems() : [];
            if (!rows) rows = pane && pane.itemsView ? pane.getCollectionTreeRows() : [];
            if (!items || items.length === 0) {
                win.alert("Please select one or more items with PDF, EPUB, HTML or text attachments.");
                return;
            }
            if (!this.confirmUpload(win, items.length)) return;
            const collectionName = rows.filter((r) => r.isCollection()).map((r) => r.ref.name).join(", ");

            progressWin = new Zotero.ProgressWindow({ closeOnClick: false });
            progressWin.changeHeadline("Sending to Voyant Tools");
            const line = new progressWin.ItemProgress(this.rootURI + "icon.png", "Gathering attachments…");
            progressWin.show();

            const form = new win.FormData();
            form.append("tool", "corpus.CorpusMetadata");

            const summary = this.pref("sendMode", "text") === "files"
                ? await this.addOriginalFiles(win, items, form, line)
                : await this.addCleanedText(win, items, form, line, collectionName);

            form.append("title", collectionName || "Zotero selection (" + this.plural(summary.count, "document") + ")");
            form.append("subTitle", "Sent from Zotero on " + new Date().toLocaleDateString());

            line.setText("Uploading " + this.plural(summary.count, "document") + " to Voyant…");
            line.setProgress(100);
            const result = await this.postForm(win, this.voyantBase() + "trombone", form);
            const corpusId = result && result.corpus && result.corpus.metadata && result.corpus.metadata.id;
            if (!corpusId) throw new Error("Voyant did not return a corpus ID.");

            const url = this.voyantBase() + "?corpus=" + corpusId;
            this.log("Corpus created: " + url);
            line.setText("Opened in Voyant: " + this.plural(summary.count, "document"));
            for (const extra of summary.lines) progressWin.addDescription(extra);
            progressWin.startCloseTimer(summary.skipped ? 12000 : 6000);

            Zotero.launchURL(url);
            this.ensureWindowVisible(win);
        }
        catch (error) {
            this.log("Error: " + error);
            Zotero.logError(error);
            if (progressWin) progressWin.close();
            win.alert("Could not send to Voyant Tools:\n\n" + error.message);
        }
    },

    /** Version 1.1 default: Zotero's extracted text, cleaned, wrapped in XML with metadata. */
    async addCleanedText(win, items, form, line, collectionName) {
        const includeMetadata = this.pref("includeMetadata", true);
        const { docs, skipped, attachmentsFound } = await ZoteroTextLayer.collectDocuments(items, {
            win,
            collection: collectionName,
            onePerItem: this.pref("onePerItem", true),
            reindexPartial: this.pref("reindexPartial", true),
            cleaning: this.cleaningOptions()
        }, (done, total, title) => {
            line.setText("Reading text " + Math.min(done + 1, total) + " of " + total + (title ? ": " + title.slice(0, 40) : ""));
            line.setProgress(total ? Math.round(100 * done / total) : 0);
        });

        if (attachmentsFound === 0) {
            throw new Error("No supported attachments found. Select items with PDF, EPUB, HTML or text attachments.");
        }
        if (docs.length === 0) {
            throw new Error("None of the attachments had usable text.\n\n"
                + skipped.slice(0, 5).map((s) => "• " + s.title + ": " + s.reason).join("\n"));
        }

        const ordered = ZoteroTextLayer.sortDocuments(docs, this.pref("sortBy", "pubDate"));
        ordered.forEach((doc, i) => {
            const xml = ZoteroTextLayer.buildDocXML(includeMetadata ? doc : { title: doc.title, text: doc.text });
            const name = String(i + 1).padStart(3, "0") + "-" + ZoteroTextLayer.slug(doc.title) + ".xml";
            form.append("upload", new win.Blob([xml], { type: "application/xml" }), name);
        });

        for (const [k, v] of Object.entries(ZoteroTextLayer.voyantXmlParams(includeMetadata))) form.append(k, v);
        // Voyant sorts documents by title unless told otherwise; keep the order chosen above.
        form.append("sort", "NOCHANGE");

        const lines = [];
        const reindexed = docs.filter((d) => d.note && d.note.startsWith("re-indexed")).length;
        const jstor = docs.filter((d) => d.report.jstorCover).length;
        const refs = docs.filter((d) => d.report.referencesCut).length;
        const before = docs.reduce((n, d) => n + d.report.charsBefore, 0);
        const after = docs.reduce((n, d) => n + d.report.charsAfter, 0);
        lines.push("Cleaning removed " + (before ? Math.max(0, Math.round(100 * (before - after) / before)) : 0) + "% of the raw text"
            + (jstor ? "; " + this.plural(jstor, "JSTOR cover page") : "")
            + (refs ? "; " + this.plural(refs, "reference list") + " cut" : "") + ".");
        if (reindexed) lines.push(this.plural(reindexed, "item") + " re-indexed in full first.");
        if (skipped.length) {
            lines.push("Skipped " + skipped.length + ": "
                + skipped.slice(0, 3).map((s) => s.title.slice(0, 30) + " — " + s.reason).join("; ")
                + (skipped.length > 3 ? "; …" : ""));
        }
        for (const d of docs) this.log("Prepared \"" + d.title + "\" — " + d.extras.textSource + " — " + d.extras.cleaning);
        for (const s of skipped) this.log("Skipped \"" + s.title + "\" — " + s.reason);

        return { count: docs.length, skipped: skipped.length, lines };
    },

    /** Version 1.0 behaviour: upload the original files and let Voyant extract the text. */
    async addOriginalFiles(win, items, form, line) {
        const pairs = await ZoteroTextLayer.resolveAttachments(items, { onePerItem: false });
        if (pairs.length === 0) {
            throw new Error("No supported attachments found. Select items with PDF, EPUB, HTML or text attachments.");
        }
        let count = 0;
        const skipped = [];
        for (const { attachment } of pairs) {
            line.setText("Reading file " + (count + skipped.length + 1) + " of " + pairs.length);
            const path = await attachment.getFilePathAsync();
            if (!path) {
                skipped.push(attachment.attachmentFilename || attachment.key);
                continue;
            }
            const bytes = await IOUtils.read(path);
            const blob = new win.Blob([bytes], { type: attachment.attachmentContentType || "application/octet-stream" });
            form.append("upload", blob, attachment.attachmentFilename || "document");
            count++;
        }
        if (count === 0) throw new Error("None of the attachment files are on this computer.");
        const lines = skipped.length ? ["Skipped " + this.plural(skipped.length, "missing file") + "."] : [];
        return { count, skipped: skipped.length, lines };
    },

    /** POST a form and resolve with the parsed JSON reply. */
    postForm(win, url, form) {
        return new Promise((resolve, reject) => {
            const xhr = new win.XMLHttpRequest();
            xhr.open("POST", url, true);
            xhr.timeout = 10 * 60 * 1000;
            xhr.onload = () => {
                if (xhr.status !== 200) {
                    reject(new Error("Voyant replied " + xhr.status + " " + xhr.statusText + "\n"
                        + String(xhr.responseText || "").slice(0, 300)));
                    return;
                }
                try {
                    resolve(JSON.parse(xhr.responseText));
                }
                catch (e) {
                    reject(new Error("Voyant's reply was not the expected JSON:\n" + String(xhr.responseText || "").slice(0, 300)));
                }
            };
            xhr.onerror = () => reject(new Error("Network error while uploading to " + url));
            xhr.ontimeout = () => reject(new Error("The upload to Voyant timed out after 10 minutes."));
            xhr.send(form);
        });
    },

    ensureWindowVisible(win) {
        if (win && Zotero.isMac) {
            try {
                win.focus();
                if (win.windowState === win.STATE_MINIMIZED) win.restore();
            }
            catch (e) {
                this.log("Error ensuring window visibility: " + e);
            }
        }
    },

    // ------------------------------------------------------------------ menus

    registerMenus() {
        const winOf = (event) => event?.target?.ownerDocument?.defaultView || Zotero.getMainWindow();
        Zotero.MenuManager.registerMenu({
            menuID: "zotero-to-voyant-tools",
            pluginID: this.id,
            target: "main/menubar/tools",
            menus: [{
                menuType: "menuitem",
                l10nID: "zotero-to-voyant-send",
                onCommand: (event) => this.sendToVoyant({ win: winOf(event) })
            }]
        });
        Zotero.MenuManager.registerMenu({
            menuID: "zotero-to-voyant-items",
            pluginID: this.id,
            target: "main/library/item",
            menus: [{
                menuType: "menuitem",
                l10nID: "zotero-to-voyant-send",
                onShowing: (event, context) => {
                    context.setVisible((context.items || []).some((i) => i.isRegularItem() || i.isAttachment()));
                },
                onCommand: (event, context) => this.sendToVoyant({
                    win: winOf(event),
                    items: context.items || [],
                    rows: context.collectionTreeRows || []
                })
            }]
        });
        // Zotero removes these itself when the plugin is turned off or updated
    },

    // The menu labels are in locale/en-US/zotero-to-voyant.ftl, which each window has to load
    addToWindow(window) {
        window.MozXULElement.insertFTLIfNeeded(this.FTL_FILE);
    },

    removeFromWindow(window) {
        const link = window.document.querySelector('link[href="' + this.FTL_FILE + '"]');
        if (link) link.remove();
    }
};

function startup(data, reason) {
    ZoteroToVoyant.init(data);
    // Windows that are already open when the plugin is installed or enabled
    for (const win of Zotero.getMainWindows()) {
        if (win.ZoteroPane) ZoteroToVoyant.addToWindow(win);
    }
}

function shutdown(data, reason) {
    for (const win of Zotero.getMainWindows()) ZoteroToVoyant.removeFromWindow(win);
    delete Zotero.ZoteroToVoyant;
}

function install(data, reason) {}

function uninstall(data, reason) {}

function onMainWindowLoad({ window }) {
    ZoteroToVoyant.addToWindow(window);
}

function onMainWindowUnload({ window }) {
    ZoteroToVoyant.removeFromWindow(window);
}
