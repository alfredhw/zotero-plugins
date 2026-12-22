/* Data & Code Finder — core
 *
 * Evidence ladder, strongest first:
 *   1. The paper itself: Data/Code Availability statements, abstract, notes,
 *      body text and reference list (Zotero's indexed full text).
 *   2. Registries that link papers to data/code: DataCite, Crossref, ScholeXplorer
 *      (+ Hugging Face Papers for arXiv items).
 *   3. Possible matches by title/author — only on request, clearly labelled.
 *
 * UI: an item-pane section ("Data & Code"), an optional item-list column, and a
 * context-menu scan for a selection or a whole collection.
 */

var DataCode = {
    id: null,
    version: null,
    rootURI: null,
    PREF: "extensions.data-code-finder.",
    CACHE_VERSION: 2,
    HTML_NS: "http://www.w3.org/1999/xhtml",

    _cache: new Map(),
    _saveTimer: null,
    _inflight: new Map(),
    _refreshers: new Set(),
    _paneID: null,
    _columnKey: null,

    // Evidence kinds → weight and wording
    EVIDENCE: {
        statement: { w: 5, label: "Availability statement" },
        abstract: { w: 4, label: "In abstract" },
        datacite: { w: 4, label: "DataCite" },
        crossref: { w: 4, label: "Crossref" },
        hf: { w: 3, label: "Hugging Face Papers" },
        note: { w: 3, label: "In your notes" },
        extra: { w: 3, label: "In Extra field" },
        scholix: { w: 3, label: "ScholeXplorer" },
        "crossref-ref": { w: 2, label: "Cited in reference list" },
        reftext: { w: 2, label: "Cited in reference list" },
        text: { w: 1, label: "Mentioned in text" },
    },
    ARTICLE_TYPES: new Set(["JournalArticle", "Text", "Preprint", "BookChapter", "Book", "ConferencePaper",
        "ConferenceProceeding", "Dissertation", "Report", "PeerReview", "Journal", "Standard"]),

    // ------------------------------------------------------------------ lifecycle

    init({ id, version, rootURI }) {
        this.id = id;
        this.version = version;
        this.rootURI = rootURI;
        Zotero.DataCodeFinder = this;
    },

    log(msg) {
        Zotero.debug("[Data & Code] " + msg);
    },

    pref(name) {
        return Zotero.Prefs.get(this.PREF + name, true);
    },

    async startup() {
        await this.loadCache();
        this.registerSection();
        await this.registerColumn();
        this.registerPrefs();
        this.registerMenus();
        for (const win of Zotero.getMainWindows()) this.addToWindow(win);
    },

    async shutdown() {
        try { if (this._paneID) Zotero.ItemPaneManager.unregisterSection(this._paneID); } catch (e) {}
        try { if (this._columnKey) Zotero.ItemTreeManager.unregisterColumn(this._columnKey); } catch (e) {}
        for (const win of Zotero.getMainWindows()) this.removeFromWindow(win);
        await this.flushCache();
        delete Zotero.DataCodeFinder;
    },

    // ------------------------------------------------------------------ cache

    get cachePath() {
        return PathUtils.join(Zotero.DataDirectory.dir, "data-code-finder-cache.json");
    },

    async loadCache() {
        try {
            if (!(await IOUtils.exists(this.cachePath))) return;
            const json = await IOUtils.readJSON(this.cachePath);
            if (json?.v !== this.CACHE_VERSION) return;
            for (const [k, v] of Object.entries(json.items || {})) this._cache.set(k, v);
            this.log(`Loaded ${this._cache.size} saved results`);
        }
        catch (e) {
            this.log("Could not read cache: " + e);
        }
    },

    saveCacheSoon() {
        if (this._saveTimer) clearTimeout(this._saveTimer);
        this._saveTimer = setTimeout(() => this.flushCache(), 3000);
    },

    async flushCache() {
        if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
        try {
            const items = Object.fromEntries(this._cache);
            await IOUtils.writeJSON(this.cachePath, { v: this.CACHE_VERSION, items },
                { tmpPath: this.cachePath + ".tmp" });
        }
        catch (e) {
            this.log("Could not write cache: " + e);
        }
    },

    async clearCache() {
        this._cache.clear();
        await this.flushCache();
        this.refreshAll();
    },

    cacheKey(item) {
        return `${item.libraryID}/${item.key}`;
    },

    getCached(item) {
        const c = this._cache.get(this.cacheKey(item));
        if (!c) return null;
        const days = Number(this.pref("cacheDays")) || 30;
        c.stale = Date.now() - c.t > days * 864e5;
        return c;
    },

    // ------------------------------------------------------------------ item info

    field(item, name) {
        try { return item.getField(name) || ""; } catch (e) { return ""; }
    },

    itemInfo(item) {
        const extra = this.field(item, "extra");
        let doi = this.field(item, "DOI");
        if (!doi) {
            const m = extra.match(/^\s*DOI:\s*(\S+)/mi);
            if (m) doi = m[1];
        }
        doi = (doi && Zotero.Utilities.cleanDOI(doi)) || "";
        doi = doi.toLowerCase();
        const url = this.field(item, "url");
        const archiveID = this.field(item, "archiveID");
        const date = Zotero.Date.strToDate(this.field(item, "date"));
        return {
            doi,
            arxiv: DataCodeExtract.findArxivID(doi, url, extra, archiveID),
            title: this.field(item, "title"),
            year: date && date.year ? String(date.year) : "",
            abstract: this.field(item, "abstractNote"),
            extra,
            surnames: item.getCreators().map((c) => c.lastName || c.name || "").filter(Boolean),
        };
    },

    async gatherTexts(item, info) {
        const texts = [];
        if (info.abstract) texts.push({ source: "abstract", label: "abstract", text: info.abstract });
        if (info.extra) texts.push({ source: "extra", label: "Extra field", text: info.extra });

        let fulltextFiles = 0, candidates = 0;
        for (const att of Zotero.Items.get(item.getAttachments())) {
            if (!att || !att.isAttachment() || att.deleted) continue;
            const ct = att.attachmentContentType || "";
            if (!/pdf|epub|html|plain/i.test(ct)) continue;
            candidates++;
            let text = "";
            try {
                text = await this.withTimeout(Promise.resolve(att.attachmentText), 20000);
            }
            catch (e) {
                this.log("attachmentText failed: " + e);
            }
            if (!text) {
                try {
                    const f = Zotero.FullText.getItemCacheFile(att);
                    if (f && (await IOUtils.exists(f.path))) text = await IOUtils.readUTF8(f.path);
                }
                catch (e) {}
            }
            if (text) {
                fulltextFiles++;
                texts.push({ source: "fulltext", label: this.field(att, "title") || "attachment",
                    text: text.slice(0, 3000000) });
            }
        }

        for (const note of Zotero.Items.get(item.getNotes())) {
            if (!note || note.deleted) continue;
            const html = note.getNote() || "";
            // keep link targets, drop markup
            const plain = html.replace(/<a\b[^>]*href="([^"]+)"[^>]*>/gi, " $1 ")
                .replace(/<[^>]+>/g, " ")
                .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
                .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ");
            texts.push({ source: "note", label: "note", text: plain });
        }
        return { texts, fulltextFiles, candidates };
    },

    withTimeout(promise, ms) {
        return Promise.race([
            promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), ms)),
        ]);
    },

    // ------------------------------------------------------------------ lookup

    async lookup(item, { force = false } = {}) {
        const key = this.cacheKey(item);
        if (!force) {
            const c = this.getCached(item);
            if (c && !c.stale) return c;
        }
        if (this._inflight.has(key)) return this._inflight.get(key);
        const p = this._doLookup(item)
            .then((res) => {
                this._cache.set(key, res);
                this.saveCacheSoon();
                return res;
            })
            .finally(() => this._inflight.delete(key));
        this._inflight.set(key, p);
        return p;
    },

    async _doLookup(item) {
        const S = DataCodeSources;
        const info = this.itemInfo(item);
        const looked = [];
        const cands = new Map();
        let preprints = [];

        const add = (c, ev) => {
            const key = c.doi ? "doi:" + c.doi.toLowerCase() : "url:" + (c.url || "").toLowerCase().replace(/\/+$/, "");
            let cur = cands.get(key);
            if (!cur) {
                cur = { doi: c.doi ? c.doi.toLowerCase() : null, url: c.url || (c.doi ? `https://doi.org/${c.doi}` : ""),
                    evidence: [] };
                cands.set(key, cur);
            }
            for (const k of ["type", "host", "subtype", "label"]) if (c[k] && !cur[k]) cur[k] = c[k];
            if (c.meta && (!cur.meta || c.meta.fromDataCite)) cur.meta = c.meta;
            if (!cur.evidence.some((e) => e.kind === ev.kind && e.label === ev.label)) cur.evidence.push(ev);
        };

        // 1. The paper itself
        const { texts, fulltextFiles, candidates } = await this.gatherTexts(item, info);
        let textFound = 0;
        for (const t of texts) {
            const hits = DataCodeExtract.mine(t.text, { source: t.source, sourceLabel: t.label, ownDOI: info.doi });
            for (const h of hits) {
                let kind;
                if (t.source === "fulltext") {
                    kind = h.context === "statement" ? "statement" : h.context === "references" ? "reftext" : "text";
                }
                else if (t.source === "abstract") kind = h.context === "statement" ? "statement" : "abstract";
                else kind = t.source; // note / extra
                add({ doi: h.doi, url: h.url, type: h.type, host: h.host, subtype: h.subtype, label: h.label },
                    { kind, label: this.EVIDENCE[kind].label, snippet: (h.snippet || "").slice(0, 320),
                        where: t.source === "fulltext" ? t.label : "" });
                textFound++;
            }
        }
        let textDetail = fulltextFiles
            ? `${fulltextFiles} file${fulltextFiles > 1 ? "s" : ""}`
            : candidates ? "file not indexed" : "no file";
        looked.push({ name: "Paper text", status: "done", detail: textDetail, noFullText: !fulltextFiles });

        // 2. Registries (need a DOI)
        if (info.doi) {
            const jobs = [
                ["DataCite", async () => {
                    const res = await S.dataciteRelatedTo(info.doi);
                    for (const r of res) {
                        r.fromDataCite = true;
                        add({ doi: r.doi, type: r.type, meta: r },
                            { kind: "datacite", label: "DataCite: " + (r.relations.join(", ") || "related") });
                    }
                    return res.length;
                }],
                ["Crossref", async () => {
                    const res = await S.crossrefWork(info.doi, this.pref("crossrefMailto"));
                    if (!res) return 0;
                    preprints = res.preprints;
                    for (const r of res.relations) {
                        add({ doi: r.doi, url: r.url }, { kind: "crossref", label: "Crossref: " + r.relation });
                    }
                    for (const d of res.refDOIs.slice(0, 150)) {
                        add({ doi: d }, { kind: "crossref-ref", label: this.EVIDENCE["crossref-ref"].label });
                    }
                    return res.relations.length;
                }],
            ];
            if (this.pref("useScholix")) {
                jobs.push(["ScholeXplorer", async () => {
                    const [d, s] = await Promise.all([S.scholix(info.doi, "dataset"), S.scholix(info.doi, "software")]);
                    for (const r of [...d, ...s]) {
                        add({ doi: r.doi, url: r.url, type: r.type,
                            meta: { title: r.title, creators: r.creators, publisher: r.publisher, year: r.year, type: r.type } },
                        { kind: "scholix", label: "ScholeXplorer: " + r.relation });
                    }
                    return d.length + s.length;
                }]);
            }
            await Promise.all(jobs.map(async ([name, fn]) => {
                try {
                    const n = await fn();
                    looked.push({ name, status: "done", count: n });
                }
                catch (e) {
                    looked.push({ name, status: "error", detail: String(e.message || e) });
                }
            }));
        }
        else {
            looked.push({ name: "Registries", status: "skipped", detail: "no DOI on this item" });
        }

        // 3. Hugging Face (arXiv items)
        let hf = null;
        if (info.arxiv && this.pref("useHuggingFace")) {
            try {
                hf = await S.huggingFacePaper(info.arxiv);
                if (hf?.githubRepo) {
                    add({ url: hf.githubRepo, type: "code", host: "GitHub", subtype: "Repository",
                        label: hf.githubRepo.replace(/^https?:\/\/github\.com\//, "") },
                    { kind: "hf", label: this.EVIDENCE.hf.label });
                }
                looked.push({ name: "Hugging Face", status: "done", count: hf ? 1 : 0 });
            }
            catch (e) {
                looked.push({ name: "Hugging Face", status: "error", detail: String(e.message || e) });
            }
        }

        // 4. Resolve types/metadata for DOIs via one batched DataCite call
        const exclude = new Set([info.doi, ...preprints].filter(Boolean));
        const needMeta = [...cands.values()]
            .filter((c) => c.doi && !exclude.has(c.doi) && !(c.meta && c.meta.fromDataCite))
            .map((c) => c.doi)
            .slice(0, 200);
        if (needMeta.length) {
            try {
                const map = await S.dataciteLookup(needMeta);
                for (const c of cands.values()) {
                    const rec = c.doi && map.get(c.doi);
                    if (rec) {
                        rec.fromDataCite = true;
                        c.meta = rec;
                        if (rec.type !== "other" || !c.type) c.type = rec.type;
                    }
                }
            }
            catch (e) {
                looked.push({ name: "DataCite (types)", status: "error", detail: String(e.message || e) });
            }
        }

        // 5. Filter and score
        const findings = [];
        for (const c of cands.values()) {
            if (c.doi && exclude.has(c.doi)) continue;
            const kinds = new Set(c.evidence.map((e) => e.kind));
            const fromRegistry = ["datacite", "scholix", "crossref", "hf"].some((k) => kinds.has(k));
            const rtg = c.meta?.resourceTypeGeneral || "";

            if (c.doi && !fromRegistry) {
                // A DOI found in text or a reference list counts only if it is data or code.
                const isDataOrCode = c.meta && (c.meta.type === "data" || c.meta.type === "code");
                const keepAsOther = kinds.has("statement") && !this.ARTICLE_TYPES.has(rtg);
                if (!isDataOrCode && !keepAsOther) continue;
            }
            if (c.doi && kinds.size === 1 && kinds.has("crossref-ref") && !(c.meta && c.meta.type !== "other")) continue;

            const type = c.type || (c.meta && c.meta.type) || "other";
            const weights = [...kinds].map((k) => this.EVIDENCE[k]?.w || 1);
            const score = Math.max(...weights) + 0.5 * (kinds.size - 1);
            const m = c.meta || {};
            findings.push({
                id: c.doi ? "doi:" + c.doi : "url:" + c.url,
                doi: c.doi,
                url: c.url || (c.doi ? `https://doi.org/${c.doi}` : ""),
                title: m.title || c.label || c.url,
                creators: (m.creators || []).slice(0, 20),
                year: m.year || "",
                publisher: m.publisher || "",
                host: c.host || "",
                type,
                subtype: c.subtype || this.typeLabel(m.resourceTypeGeneral || m.resourceType)
                    || (type === "data" ? "Dataset" : type === "code" ? "Software" : "Link"),
                evidence: c.evidence.sort((a, b) => (this.EVIDENCE[b.kind]?.w || 0) - (this.EVIDENCE[a.kind]?.w || 0)),
                score,
            });
        }
        findings.sort((a, b) => b.score - a.score || (a.title || "").localeCompare(b.title || ""));

        return {
            v: this.CACHE_VERSION,
            t: Date.now(),
            doi: info.doi,
            arxiv: info.arxiv,
            findings,
            looked,
            hf,
            counts: {
                data: findings.filter((f) => f.type === "data").length,
                code: findings.filter((f) => f.type === "code").length,
                other: findings.filter((f) => f.type === "other").length,
            },
        };
    },

    typeLabel(t) {
        if (!t) return "";
        const spaced = String(t).replace(/([a-z])([A-Z])/g, "$1 $2");
        return spaced.charAt(0).toUpperCase() + spaced.slice(1);
    },

    // ------------------------------------------------------------------ possible matches

    titleTokens(s) {
        return new Set((s || "").toLowerCase().replace(/^data\s+(from|for)\s*:\s*/, "")
            .replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2));
    },

    titleSimilarity(a, b) {
        const A = this.titleTokens(a), B = this.titleTokens(b);
        if (!A.size || !B.size) return 0;
        let n = 0;
        for (const w of A) if (B.has(w)) n++;
        return (2 * n) / (A.size + B.size);
    },

    async possibleMatches(item, knownIDs) {
        const info = this.itemInfo(item);
        const recs = await DataCodeSources.dataciteTitleSearch(info.title, info.year);
        const norm = (s) => (s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
        const surnames = new Set(info.surnames.map(norm));
        const out = [];
        for (const r of recs) {
            if (knownIDs.has("doi:" + r.doi) || r.doi === info.doi) continue;
            const sim = this.titleSimilarity(info.title, r.title);
            const shared = r.creators
                .map((c) => c.family || (c.name || "").split(",")[0])
                .filter((s) => surnames.has(norm(s)));
            if (sim >= 0.6 || (sim >= 0.35 && shared.length)) {
                out.push({
                    id: "doi:" + r.doi, doi: r.doi, url: `https://doi.org/${r.doi}`, title: r.title,
                    creators: r.creators.slice(0, 20), year: r.year, publisher: r.publisher, type: r.type,
                    subtype: this.typeLabel(r.resourceTypeGeneral || r.resourceType), host: "",
                    evidence: [{ kind: "guess",
                        label: `Title ${Math.round(sim * 100)}% similar` + (shared.length ? `, shared author: ${[...new Set(shared)].slice(0, 2).join(", ")}` : "") }],
                    score: sim + (shared.length ? 0.3 : 0),
                });
            }
        }
        return out.sort((a, b) => b.score - a.score).slice(0, 8);
    },

    // ------------------------------------------------------------------ library actions

    async findInLibrary(libraryID, f) {
        try {
            const s = new Zotero.Search();
            s.libraryID = libraryID;
            if (f.doi) s.addCondition("DOI", "contains", f.doi);
            else if (f.url) s.addCondition("url", "contains", f.url.replace(/^https?:\/\/(www\.)?/, ""));
            else return null;
            const ids = await s.search();
            const items = Zotero.Items.get(ids).filter((i) => i && !i.deleted && i.isRegularItem());
            return items[0] || null;
        }
        catch (e) {
            this.log("findInLibrary: " + e);
            return null;
        }
    },

    isRelated(a, b) {
        return a.relatedItems.includes(b.key) || b.relatedItems.includes(a.key);
    },

    async relate(a, b) {
        if (a.addRelatedItem(b)) await a.saveTx();
        if (b.addRelatedItem(a)) await b.saveTx();
    },

    setF(item, field, value) {
        if (value === undefined || value === null || value === "") return;
        let fid = Zotero.ItemFields.getID(field);
        if (!fid) return;
        if (!Zotero.ItemFields.isValidForType(fid, item.itemTypeID)) {
            fid = Zotero.ItemFields.getFieldIDFromTypeAndBase(item.itemTypeID, fid);
            if (!fid) return;
        }
        item.setField(fid, String(value));
    },

    async addFinding(paper, f) {
        const libraryID = paper.libraryID;
        const collections = paper.getCollections();
        let newItem = null;

        if (f.doi) {
            try {
                const translate = new Zotero.Translate.Search();
                translate.setIdentifier({ DOI: f.doi });
                const translators = await translate.getTranslators();
                if (translators && translators.length) {
                    translate.setTranslator(translators);
                    const items = await translate.translate({
                        libraryID,
                        collections: collections.length ? collections : false,
                        saveAttachments: false,
                    });
                    newItem = items && items[0];
                }
            }
            catch (e) {
                this.log("DOI lookup failed, falling back: " + e);
            }
        }
        if (!newItem && f.host === "GitHub") newItem = await this.createFromGitHub(f, libraryID, collections);
        if (!newItem) newItem = await this.createMinimal(f, libraryID, collections);

        await this.relate(paper, newItem);
        return newItem;
    },

    async createFromGitHub(f, libraryID, collections) {
        const m = f.url.match(/github\.com\/([^\/]+)\/([^\/#?]+)/i);
        if (!m) return null;
        let repo = null;
        try { repo = await DataCodeSources.githubRepo(`${m[1]}/${m[2]}`); } catch (e) {}
        const item = new Zotero.Item("computerProgram");
        item.libraryID = libraryID;
        this.setF(item, "title", repo?.name || m[2]);
        this.setF(item, "abstractNote", repo?.description);
        this.setF(item, "url", repo?.html_url || f.url);
        this.setF(item, "programmingLanguage", repo?.language);
        const lic = repo?.license?.spdx_id;
        if (lic && lic !== "NOASSERTION") this.setF(item, "rights", lic);
        this.setF(item, "date", (repo?.created_at || "").slice(0, 10));
        this.setF(item, "libraryCatalog", "GitHub");
        item.setCreators([{ name: repo?.owner?.login || m[1], creatorType: "programmer" }]);
        if (collections.length) item.setCollections(collections);
        await item.saveTx();
        return item;
    },

    async createMinimal(f, libraryID, collections) {
        let type = f.type === "code" ? "computerProgram" : "dataset";
        if (!Zotero.ItemTypes.getID(type)) type = "webpage";
        const item = new Zotero.Item(type);
        item.libraryID = libraryID;
        this.setF(item, "title", f.title || f.url);
        this.setF(item, "url", f.url);
        this.setF(item, "DOI", f.doi);
        this.setF(item, "date", f.year);
        this.setF(item, "publisher", f.publisher);
        this.setF(item, "libraryCatalog", f.host || f.publisher);
        const ctype = type === "computerProgram" ? "programmer" : "author";
        const creators = (f.creators || []).map((c) =>
            c.personal && c.family
                ? { firstName: c.given || "", lastName: c.family, creatorType: ctype }
                : { name: c.name, creatorType: ctype }
        ).filter((c) => c.lastName || c.name);
        if (creators.length) item.setCreators(creators);
        if (collections.length) item.setCollections(collections);
        await item.saveTx();
        return item;
    },

    // ------------------------------------------------------------------ batch scan

    async scanItems(items, win = Zotero.getMainWindow()) {
        items = items.filter((i) => i && i.isRegularItem());
        if (!items.length) {
            Services.prompt.alert(win, "Data & Code", "There are no regular items to check here.");
            return;
        }
        if (items.length > 150) {
            const ok = Services.prompt.confirm(win, "Data & Code",
                `Check ${items.length} items for data and code?\n\nEach item takes a few web requests, so this may take several minutes. Saved results are reused.`);
            if (!ok) return;
        }

        const pw = new Zotero.ProgressWindow({ closeOnClick: false });
        pw.changeHeadline("Data & Code");
        const line = new pw.ItemProgress("dataset", `Checking ${items.length} item${items.length > 1 ? "s" : ""}…`);
        pw.show();

        let done = 0, withAny = 0, failed = 0;
        const queue = items.slice();
        const worker = async () => {
            while (queue.length) {
                const it = queue.shift();
                try {
                    const r = await this.lookup(it);
                    if (r.findings.length) withAny++;
                }
                catch (e) {
                    failed++;
                    this.log("scan failed for " + it.key + ": " + e);
                }
                done++;
                line.setProgress((done / items.length) * 100);
                line.setText(`Checked ${done} of ${items.length}…`);
            }
        };
        await Promise.all([worker(), worker(), worker()]);

        line.setProgress(100);
        line.setText(`Data or code found for ${withAny} of ${items.length} item${items.length > 1 ? "s" : ""}`
            + (failed ? ` (${failed} failed)` : ""));
        if (!this.pref("columnTipShown")) {
            pw.addDescription("Tip: right-click the item list's column header and turn on “Data & Code” to see results at a glance.");
            Zotero.Prefs.set(this.PREF + "columnTipShown", true, true);
        }
        pw.startCloseTimer(9000);
        this.refreshAll();
    },

    /** Scan the collections among the selected rows or, for a library or search, the items list. */
    async scanRows(rows, win = Zotero.getMainWindow()) {
        const colls = rows.filter((r) => r.isCollection()).map((r) => r.ref);
        let items;
        if (colls.length) {
            const gather = (c) => {
                let out = c.getChildItems(false, false);
                if (Zotero.Prefs.get("recursiveCollections")) {
                    for (const sub of c.getChildCollections(false, false)) out = out.concat(gather(sub));
                }
                return out;
            };
            items = [...new Map(colls.flatMap(gather).map((i) => [i.id, i])).values()];
        }
        else {
            const view = win.ZoteroPane?.itemsView;
            items = view ? view.getSortedItems() : [];
        }
        await this.scanItems(items, win);
    },

    refreshAll() {
        try { Zotero.ItemTreeManager.refreshColumns(); } catch (e) {}
        for (const r of this._refreshers) {
            try { r(); } catch (e) {}
        }
    },

    // ------------------------------------------------------------------ column

    async registerColumn() {
        try {
            this._columnKey = await Zotero.ItemTreeManager.registerColumn({
                dataKey: "data-code",
                label: "Data & Code",
                pluginID: this.id,
                flex: 0,
                width: "110",
                zoteroPersist: ["width", "hidden", "sortDirection"],
                dataProvider: (item) => this.columnText(item),
            });
        }
        catch (e) {
            this.log("registerColumn failed: " + e);
        }
    },

    columnText(item) {
        if (!item || !item.isRegularItem()) return "";
        const c = this._cache.get(this.cacheKey(item));
        if (!c) return "";
        return this.summaryText(c, true);
    },

    summaryText(res, short = false) {
        const { data, code, other } = res.counts || { data: 0, code: 0, other: 0 };
        const parts = [];
        if (data) parts.push(`${data} data`);
        if (code) parts.push(`${code} code`);
        if (other) parts.push(`${other} other`);
        if (!parts.length) return short ? "none" : "Nothing found";
        return parts.join(" · ");
    },

    // ------------------------------------------------------------------ prefs pane

    registerPrefs() {
        try {
            Zotero.PreferencePanes.register({
                pluginID: this.id,
                src: this.rootURI + "preferences.xhtml",
                scripts: [this.rootURI + "content/preferences.js"],
                label: "Data & Code",
                image: this.rootURI + "icons/data-code-20.svg",
            });
        }
        catch (e) {
            this.log("Preference pane registration failed: " + e);
        }
    },

    // ------------------------------------------------------------------ windows & menus

    addToWindow(win) {
        const doc = win.document;
        try { win.MozXULElement.insertFTLIfNeeded("data-code-finder.ftl"); } catch (e) {}

        if (!doc.getElementById("dcf-stylesheet")) {
            const link = doc.createElementNS(this.HTML_NS, "link");
            link.id = "dcf-stylesheet";
            link.rel = "stylesheet";
            link.type = "text/css";
            link.href = this.rootURI + "content/pane.css";
            doc.documentElement.appendChild(link);
        }
    },

    removeFromWindow(win) {
        const doc = win.document;
        doc.getElementById("dcf-stylesheet")?.remove();
        doc.querySelector('[href="data-code-finder.ftl"]')?.remove();
    },

    // MenuManager adds these to every main window and removes them when the plugin shuts down
    registerMenus() {
        const winOf = (event) => event?.target?.ownerDocument?.defaultView || Zotero.getMainWindow();
        Zotero.MenuManager.registerMenu({
            menuID: "data-code-finder-items",
            pluginID: this.id,
            target: "main/library/item",
            menus: [{
                menuType: "menuitem",
                l10nID: "data-code-finder-menu-items",
                onShowing: (event, context) => {
                    context.setVisible((context.items || []).some((i) => i.isRegularItem()));
                },
                onCommand: (event, context) => {
                    this.scanItems(context.items || [], winOf(event)).catch((e) => Zotero.logError(e));
                },
            }],
        });
        Zotero.MenuManager.registerMenu({
            menuID: "data-code-finder-collection",
            pluginID: this.id,
            target: "main/library/collection",
            menus: [{
                menuType: "menuitem",
                l10nID: "data-code-finder-menu-collection",
                onCommand: (event, context) => {
                    this.scanRows(context.collectionTreeRows || [], winOf(event)).catch((e) => Zotero.logError(e));
                },
            }],
        });
    },

    // ------------------------------------------------------------------ item pane section

    registerSection() {
        this._paneID = Zotero.ItemPaneManager.registerSection({
            paneID: "data-code",
            pluginID: this.id,
            header: { l10nID: "data-code-finder-header", icon: this.rootURI + "icons/data-code-16.svg" },
            sidenav: { l10nID: "data-code-finder-sidenav", icon: this.rootURI + "icons/data-code-20.svg" },
            sectionButtons: [{
                type: "dcf-refresh",
                icon: this.rootURI + "icons/refresh-16.svg",
                l10nID: "data-code-finder-refresh",
                onClick: (args) => this.onRefreshClick(args),
            }],
            onInit: ({ body, refresh }) => {
                body.classList.add("dcf-body");
                body._dcfRefresh = refresh;
                this._refreshers.add(refresh);
            },
            onDestroy: ({ body }) => {
                if (body._dcfRefresh) this._refreshers.delete(body._dcfRefresh);
            },
            onItemChange: ({ item, setEnabled }) => {
                setEnabled(!!item && item.isRegularItem());
                return true;
            },
            onRender: (args) => this.renderSync(args),
            onAsyncRender: (args) => this.renderAsync(args),
        });
    },

    renderSync({ body, item, setSectionSummary, editable }) {
        if (!item || !item.isRegularItem()) return;
        body.dataset.dcfItem = String(item.id);
        const doc = body.ownerDocument;
        const cached = this.getCached(item);
        if (cached) {
            this.draw(body, item, cached, { setSectionSummary });
            // Not left to renderAsync(): Zotero skips that one when you come back to an item
            // it already ran for, though this redraw has just removed the buttons
            this.decorateWhenSeen(body, item, editable);
            return;
        }
        body.replaceChildren();
        if (this.pref("autoLookup")) {
            body.append(this.h(doc, "div", { class: "dcf-status" },
                "Looking in the paper and in data registries…"));
            setSectionSummary("");
        }
        else {
            const btn = this.h(doc, "button", { class: "dcf-button" }, "Find data & code");
            btn.addEventListener("click", () => this.onRefreshClick({ body, item, setSectionSummary }));
            body.append(this.h(doc, "div", { class: "dcf-status" }, btn));
        }
    },

    async renderAsync({ body, item, setSectionSummary, editable }) {
        if (!item || !item.isRegularItem()) return;
        const cached = this.getCached(item);
        if (cached && !cached.stale) return; // renderSync() has done it all
        if (!cached && !this.pref("autoLookup")) return;
        try {
            const res = await this.lookup(item, { force: !!cached });
            if (body.dataset.dcfItem !== String(item.id)) return; // user moved on
            this.draw(body, item, res, { setSectionSummary });
            await this.decorate(body, item, editable);
            try { Zotero.ItemTreeManager.refreshColumns(); } catch (e) {}
        }
        catch (e) {
            this.log("lookup failed: " + e);
            if (body.dataset.dcfItem === String(item.id) && !cached) {
                body.replaceChildren(this.h(body.ownerDocument, "div", { class: "dcf-status dcf-error" },
                    "Lookup failed: " + (e.message || e)));
            }
        }
    },

    async onRefreshClick({ body, item, setSectionSummary, editable }) {
        if (!item || !item.isRegularItem()) return;
        const doc = body.ownerDocument;
        body.dataset.dcfItem = String(item.id);
        body.replaceChildren(this.h(doc, "div", { class: "dcf-status" }, "Looking again…"));
        try {
            const res = await this.lookup(item, { force: true });
            if (body.dataset.dcfItem !== String(item.id)) return;
            this.draw(body, item, res, { setSectionSummary });
            await this.decorate(body, item, editable !== false);
            try { Zotero.ItemTreeManager.refreshColumns(); } catch (e) {}
        }
        catch (e) {
            body.replaceChildren(this.h(doc, "div", { class: "dcf-status dcf-error" }, "Lookup failed: " + (e.message || e)));
        }
    },

    // Small DOM helper
    h(doc, tag, attrs, ...children) {
        const el = doc.createElementNS(this.HTML_NS, tag);
        for (const [k, v] of Object.entries(attrs || {})) {
            if (v === undefined || v === null || v === false) continue;
            if (k === "class") el.className = v;
            else el.setAttribute(k, v);
        }
        for (const c of children.flat()) {
            if (c === undefined || c === null || c === false) continue;
            el.append(typeof c === "string" ? doc.createTextNode(c) : c);
        }
        return el;
    },

    link(doc, url, text, cls) {
        const a = this.h(doc, "a", { href: url, class: cls || "dcf-link", title: url }, text);
        a.addEventListener("click", (ev) => {
            ev.preventDefault();
            Zotero.launchURL(url);
        });
        return a;
    },

    ago(t) {
        const d = Math.floor((Date.now() - t) / 864e5);
        if (d <= 0) return "today";
        if (d === 1) return "yesterday";
        if (d < 60) return `${d} days ago`;
        return `${Math.round(d / 30)} months ago`;
    },

    creatorLine(creators) {
        if (!creators || !creators.length) return "";
        const names = creators.map((c) => c.family || c.name || "").filter(Boolean);
        if (names.length <= 3) return names.join(", ");
        return names.slice(0, 3).join(", ") + ` +${names.length - 3}`;
    },

    strength(score) {
        if (score >= 4) return "strong";
        if (score >= 2.5) return "good";
        return "mention";
    },

    draw(body, item, res, { setSectionSummary } = {}) {
        const doc = body.ownerDocument;
        body.dataset.dcfItem = String(item.id);
        body.replaceChildren();
        try { setSectionSummary && setSectionSummary(this.summaryText(res)); } catch (e) {}

        const groups = [
            ["data", "Data"],
            ["code", "Code"],
            ["other", "Other links"],
        ];
        let any = false;
        for (const [type, heading] of groups) {
            const list = res.findings.filter((f) => f.type === type);
            if (!list.length) continue;
            any = true;
            const group = this.h(doc, "div", { class: "dcf-group" },
                this.h(doc, "div", { class: "dcf-group-head" }, `${heading} (${list.length})`));
            const LIMIT = 5;
            list.forEach((f, i) => {
                const card = this.card(doc, f);
                if (i >= LIMIT) card.classList.add("dcf-hidden");
                group.append(card);
            });
            if (list.length > LIMIT) {
                const more = this.h(doc, "button", { class: "dcf-more" }, `Show ${list.length - LIMIT} more`);
                more.addEventListener("click", () => {
                    group.querySelectorAll(".dcf-hidden").forEach((c) => c.classList.remove("dcf-hidden"));
                    more.remove();
                });
                group.append(more);
            }
            body.append(group);
        }

        if (!any) {
            body.append(this.h(doc, "div", { class: "dcf-empty" }, "No data or code links found."));
        }

        const textLook = res.looked.find((l) => l.name === "Paper text");
        if (textLook?.noFullText) {
            body.append(this.h(doc, "div", { class: "dcf-hint" },
                textLook.detail === "file not indexed"
                    ? "The attached file hasn’t been indexed, so its Data Availability statement wasn’t read. Right-click the attachment → Reindex Item, then look again."
                    : "No attached full text. Data Availability statements in the paper are usually the best evidence."));
        }

        if (res.hf && (res.hf.models || res.hf.datasets || res.hf.spaces)) {
            const bits = [];
            if (res.hf.models) bits.push(`${res.hf.models} models`);
            if (res.hf.datasets) bits.push(`${res.hf.datasets} datasets`);
            if (res.hf.spaces) bits.push(`${res.hf.spaces} Spaces`);
            body.append(this.h(doc, "div", { class: "dcf-hf" },
                "On Hugging Face, ", this.link(doc, res.hf.url, bits.join(", ")), " cite this paper."));
        }

        // Footer: where we looked
        const lookedBits = res.looked.map((l) => {
            let txt = l.name;
            if (l.status === "error") txt += ": error";
            else if (l.status === "skipped") txt += ": skipped";
            else if (l.detail) txt += ` (${l.detail})`;
            else if (typeof l.count === "number") txt += ` (${l.count})`;
            return this.h(doc, "span", { class: "dcf-looked-item dcf-" + l.status, title: l.detail || "" }, txt);
        });
        const footer = this.h(doc, "div", { class: "dcf-footer" },
            this.h(doc, "div", { class: "dcf-looked" }, "Looked in: ",
                ...lookedBits.flatMap((b, i) => (i ? [" · ", b] : [b]))));

        const possibleBox = this.h(doc, "div", { class: "dcf-possible" });
        const possibleBtn = this.h(doc, "button", { class: "dcf-linkbutton" }, "Look for possible matches");
        possibleBtn.addEventListener("click", async () => {
            possibleBtn.disabled = true;
            possibleBtn.textContent = "Searching DataCite by title…";
            try {
                const known = new Set(res.findings.map((f) => f.id));
                const matches = await this.possibleMatches(item, known);
                possibleBtn.remove();
                if (!matches.length) {
                    possibleBox.append(this.h(doc, "div", { class: "dcf-empty" }, "No likely matches by title or author."));
                }
                else {
                    possibleBox.append(this.h(doc, "div", { class: "dcf-group-head" },
                        `Possible matches (${matches.length}) — unverified`));
                    for (const f of matches) possibleBox.append(this.card(doc, f, true));
                    await this.decorate(possibleBox, item, true);
                }
            }
            catch (e) {
                possibleBtn.disabled = false;
                possibleBtn.textContent = "Search failed — try again";
            }
        });

        footer.append(this.h(doc, "div", { class: "dcf-checked" },
            `Checked ${this.ago(res.t)}${res.doi ? "" : " · no DOI, so registries were skipped"}. `,
            possibleBtn));
        body.append(footer, possibleBox);
        body._dcfFindings = new Map([...res.findings].map((f) => [f.id, f]));
    },

    card(doc, f, isGuess = false) {
        const s = isGuess ? "guess" : this.strength(f.score);
        const meta = [f.publisher || f.host, f.year, this.creatorLine(f.creators)].filter(Boolean).join(" · ");
        const snippetEv = f.evidence.find((e) => e.snippet);
        const chips = f.evidence.map((e) =>
            this.h(doc, "span", { class: "dcf-chip dcf-chip-" + e.kind, title: e.where ? `in ${e.where}` : "" }, e.label));

        const card = this.h(doc, "div", { class: `dcf-card dcf-s-${s}`, "data-finding": f.id },
            this.h(doc, "div", { class: "dcf-row1" },
                this.h(doc, "span", { class: "dcf-kind" }, f.subtype || f.type),
                this.link(doc, f.url, f.title || f.url, "dcf-title")),
            meta ? this.h(doc, "div", { class: "dcf-meta" }, meta) : null,
            this.h(doc, "div", { class: "dcf-chips" }, chips),
            snippetEv ? this.h(doc, "div", { class: "dcf-snippet", title: snippetEv.snippet },
                "“" + snippetEv.snippet + "”") : null,
            this.h(doc, "div", { class: "dcf-actions" }));
        card._dcfFinding = f;
        return card;
    },

    /** Run decorate() once the section scrolls into view, since it searches the library. */
    decorateWhenSeen(body, item, editable) {
        const first = body.firstElementChild;
        if (!first) return;
        const observer = new body.ownerDocument.defaultView.IntersectionObserver((entries) => {
            if (!entries.some((e) => e.isIntersecting)) return;
            observer.disconnect();
            this.decorate(body, item, editable).catch((e) => Zotero.logError(e));
        });
        observer.observe(first);
    },

    /** Fill in each card's action button based on what's already in the library. */
    async decorate(container, paper, editable = true) {
        const cards = [...container.querySelectorAll(".dcf-card")];
        for (const card of cards) {
            const f = card._dcfFinding;
            const box = card.querySelector(".dcf-actions");
            if (!f || !box) continue;
            const doc = card.ownerDocument;
            const match = await this.findInLibrary(paper.libraryID, f);
            box.replaceChildren();

            if (match) {
                const related = this.isRelated(paper, match);
                const show = this.h(doc, "button", { class: "dcf-button dcf-subtle" },
                    related ? "Related ✓ · Show" : "In library · Show");
                show.addEventListener("click", () => this.showItem(match));
                box.append(show);
                if (!related && editable) {
                    const rel = this.h(doc, "button", { class: "dcf-button" }, "Relate");
                    rel.addEventListener("click", async () => {
                        rel.disabled = true;
                        await this.relate(paper, match);
                        await this.decorate(card.parentNode, paper, editable);
                    });
                    box.append(rel);
                }
            }
            else if (editable) {
                const add = this.h(doc, "button", { class: "dcf-button" }, "Add & relate");
                add.addEventListener("click", async () => {
                    add.disabled = true;
                    add.textContent = "Adding…";
                    try {
                        await this.addFinding(paper, f);
                        await this.decorate(card.parentNode, paper, editable);
                    }
                    catch (e) {
                        Zotero.logError(e);
                        add.disabled = false;
                        add.textContent = "Couldn’t add — retry";
                    }
                });
                box.append(add);
            }
        }
    },

    showItem(item) {
        // selectItem() switches to a library tab by itself
        Zotero.getActiveZoteroPane()?.selectItem(item.id);
    },
};
