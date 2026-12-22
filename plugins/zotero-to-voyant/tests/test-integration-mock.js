// End-to-end check outside Zotero: a mocked Zotero runs bootstrap.js, which
// uploads to the real Voyant server. Run with: node tests/test-integration-mock.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const root = path.join(__dirname, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "z2v-"));

// ---- fixtures -------------------------------------------------------------
const jstorText = fs.readFileSync(path.join(__dirname, "test-text-layer.js"), "utf8")
    .match(/const jstor = `([\s\S]*?)`;/)[1];
function writeCache(key, text) {
    const dir = path.join(tmp, key);
    fs.mkdirSync(dir, { recursive: true });
    if (text !== null) fs.writeFileSync(path.join(dir, ".zotero-ft-cache"), text);
    const file = path.join(dir, "file");
    fs.writeFileSync(file, "binary");
    return file;
}

let nextID = 1;
const registry = new Map();
function mkItem(props) {
    const item = Object.assign({
        id: nextID++, key: "K" + String(nextID).padStart(7, "0"), libraryID: 1, itemTypeID: 1,
        parentItemID: null, parentItem: null, fields: {}, creators: [], tags: [], children: [],
        isAttachment() { return !!this.attachmentContentType; },
        isRegularItem() { return !this.attachmentContentType; },
        getField(f) { return this.fields[f] || ""; },
        getCreators() { return this.creators; },
        getTags() { return this.tags.map((tag) => ({ tag })); },
        getAttachments() { return this.children.map((c) => c.id); },
        async getFilePathAsync() { return this.filePath || false; }
    }, props);
    registry.set(item.id, item);
    return item;
}
function attach(parent, contentType, cacheText, filename) {
    const a = mkItem({ attachmentContentType: contentType, attachmentFilename: filename, attachmentLinkMode: 0 });
    a.filePath = writeCache(a.key, cacheText);
    if (parent) { a.parentItemID = parent.id; a.parentItem = parent; parent.children.push(a); }
    return a;
}

const later = mkItem({ fields: { title: "Rivers and Memory in the Upper Midwest", date: "May 1, 2019", publicationTitle: "Journal of Rivers", DOI: "10.1/rivers" },
    creators: [{ firstName: "Jane", lastName: "Smith", creatorTypeID: 8 }, { firstName: "Ed", lastName: "Itor", creatorTypeID: 9 }], tags: ["rivers", "memory"] });
attach(later, "text/html", "SNAPSHOT TEXT should not be used", "snapshot.html");
attach(later, "application/pdf", jstorText, "Smith 2019.pdf");

const early = mkItem({ fields: { title: "Mills of the Prairie", date: "1998", publicationTitle: "Prairie Review" },
    creators: [{ firstName: "Ann", lastName: "Jones", creatorTypeID: 8 }] });
attach(early, "application/pdf", "The mill stood by the river. Mills turned grain to flour. The ﬁrst mill burned.", "Jones 1998.pdf");

const scanned = mkItem({ fields: { title: "A Scanned Book", date: "1950" } });
attach(scanned, "application/pdf", null, "scan.pdf");

const standalone = attach(null, "text/plain", null, "notes.txt");
fs.writeFileSync(standalone.filePath, "Standalone notes about rivers, valleys, and floods.");
standalone.fields.title = "Field notes";

// ---- Zotero mock ------------------------------------------------------------
const launched = [];
const debug = [];
class ItemProgress {
    constructor(icon, text) { this.text = text; }
    setText(t) { this.text = t; }
    setProgress(p) { this.p = p; }
}
class ProgressWindow {
    constructor() { this.ItemProgress = ItemProgress; this.descriptions = []; }
    changeHeadline() {} show() {} close() {} startCloseTimer() {}
    addDescription(d) { this.descriptions.push(d); }
}
let lastProgress;
const win = {
    FormData, Blob,
    alert(msg) { throw new Error("ALERT: " + msg); },
    XMLHttpRequest: class {
        open(method, url) { this.method = method; this.url = url; }
        async send(body) {
            try {
                const r = await fetch(this.url, { method: this.method, body });
                this.status = r.status; this.statusText = r.statusText;
                this.responseText = await r.text();
                this.onload();
            }
            catch (e) { this.onerror(e); }
        }
    }
};
const rows = [{ isCollection: () => true, ref: { name: "Rivers test collection" } }];
const selected = [later, early, scanned, standalone, later.children[1]]; // includes a duplicate child

win.ZoteroPane = { itemsView: {}, getSelectedItems: () => selected, getCollectionTreeRows: () => rows };

global.Zotero = {
    isMac: false,
    debug: (m) => debug.push(m),
    logError: (e) => debug.push("ERROR " + e),
    Prefs: { get: (k) => (process.env.MODE === "files" && k.endsWith("sendMode") ? "files" : undefined) },
    getMainWindow: () => win,
    getMainWindows: () => [],
    MenuManager: { registerMenu: () => {} },
    PreferencePanes: { register: async () => {} },
    ProgressWindow: class extends ProgressWindow { constructor() { super(); lastProgress = this; } },
    launchURL: (u) => launched.push(u),
    Items: { getAsync: async (ids) => ids.map((id) => registry.get(id)) },
    Attachments: { LINK_MODE_LINKED_URL: 3 },
    Fulltext: {
        INDEX_STATE_UNAVAILABLE: 0, INDEX_STATE_UNINDEXED: 1, INDEX_STATE_PARTIAL: 2, INDEX_STATE_INDEXED: 3, INDEX_STATE_QUEUED: 4,
        isCachedMIMEType: (t) => ["application/pdf", "text/html", "application/epub+zip"].includes(t),
        getIndexedState: async (a) => (fs.existsSync(path.join(tmp, a.key, ".zotero-ft-cache")) ? 3 : 1),
        indexItems: async () => {},
        getItemCacheFile: (a) => ({ path: path.join(tmp, a.key, ".zotero-ft-cache") })
    },
    File: { getContentsAsync: async (p) => fs.readFileSync(p, "utf8") },
    Date: {
        strToDate: (s) => {
            const d = new Date(s);
            if (/^\d{4}$/.test(s)) return { year: +s };
            return { year: d.getFullYear(), month: d.getMonth(), day: d.getDate() };
        }
    },
    CreatorTypes: { getPrimaryIDForType: () => 8 },
    ItemTypes: { getName: () => "journalArticle" },
    API: { getLibraryPrefix: () => "library" }
};
global.IOUtils = { exists: async (p) => fs.existsSync(p), read: async (p) => fs.readFileSync(p) };
const asked = [];
global.Services = {
    prompt: { BUTTON_POS_0: 1, BUTTON_POS_1: 256, BUTTON_TITLE_IS_STRING: 127, BUTTON_TITLE_CANCEL: 2,
        confirmEx: (w, title, text) => { asked.push(text); return 0; } },
    scriptloader: { loadSubScriptWithOptions: (url) => vm.runInThisContext(fs.readFileSync(url, "utf8"), { filename: url }) }
};

vm.runInThisContext(fs.readFileSync(path.join(root, "bootstrap.js"), "utf8"), { filename: "bootstrap.js" });
startup({ id: "zotero-to-voyant@alfredhw.com", version: "1.1.2", rootURI: root + "/" });

(async () => {
    await Zotero.ZoteroToVoyant.sendToVoyant();
    assert.strictEqual(launched.length, 1, "Voyant URL was not opened. Debug:\n" + debug.join("\n"));
    assert(asked.length === 1 && asked[0].includes("voyant-tools.org"), "should ask before uploading");
    console.log("opened:", launched[0]);
    console.log("progress notes:\n  " + lastProgress.descriptions.join("\n  "));
    const corpus = new URL(launched[0]).searchParams.get("corpus");
    if (process.env.MODE === "files") { console.log("files mode OK"); return; }

    const meta = await (await fetch("https://voyant-tools.org/trombone?tool=corpus.CorpusMetadata&corpus=" + corpus)).json();
    console.log("corpus title:", meta.corpus.metadata.title, "|", meta.corpus.metadata.subTitle);
    assert.strictEqual(meta.corpus.metadata.title, "Rivers test collection");

    const docs = (await (await fetch("https://voyant-tools.org/trombone?tool=corpus.DocumentsMetadata&corpus=" + corpus)).json())
        .documentsMetadata.documents;
    for (const d of docs) {
        console.log(`  ${d.index}. ${d.title} | ${d.author} | ${d.pubDate} | ${d.collection} | kw=${d.keyword} | ${d["extra.publication"]} | ${d["extra.zoteroUri"]}`);
        console.log(`     cleaning: ${d["extra.cleaning"]} | source: ${d["extra.textSource"]}`);
    }
    assert.deepStrictEqual(docs.map((d) => d.title), ["Mills of the Prairie", "Rivers and Memory in the Upper Midwest", "Field notes"]);
    assert.strictEqual(docs.length, 3, "scanned PDF should be skipped and duplicates removed");

    const terms = (await (await fetch("https://voyant-tools.org/trombone?tool=corpus.CorpusTerms&limit=500&corpus=" + corpus)).json())
        .corpusTerms.terms.map((t) => t.term);
    for (const bad of ["jstor", "downloaded", "utc", "snapshot", "abbott", "ﬁrst"]) {
        assert(!terms.includes(bad), "unwanted term in corpus: " + bad);
    }
    assert(terms.includes("first") && terms.includes("described"), "expected cleaned terms missing");
    console.log("\nIntegration test passed: " + docs.length + " documents, " + terms.length + " terms");
})().catch((e) => { console.error(e); process.exitCode = 1; });
