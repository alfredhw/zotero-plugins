// Runs bootstrap.js against a mocked Zotero: menus, tab, host bridge,
// corpus building with page breaks, and opening a PDF at a page.
// Run with: node tests/test-bootstrap-mock.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-'));
const E = require('../content/engine.js');

// ---- items ----------------------------------------------------------------
let nextID = 1;
const registry = new Map();
function mkItem(props) {
	const item = Object.assign({
		id: nextID++, libraryID: 1, itemTypeID: 1, deleted: false,
		parentItemID: null, parentItem: null, fields: {}, creators: [], tags: [], children: [],
		isAttachment() { return !!this.attachmentContentType; },
		isRegularItem() { return !this.attachmentContentType && !this.isNoteItem; },
		getField(f) { return this.fields[f] || ''; },
		getCreators() { return this.creators; },
		getTags() { return this.tags.map((tag) => ({ tag })); },
		getAttachments() { return this.children.map((c) => c.id); },
		async getFilePathAsync() { return this.filePath || false; }
	}, props);
	item.key = item.key || 'K' + String(item.id).padStart(7, '0');
	registry.set(item.id, item);
	return item;
}
function attach(parent, type, cacheText) {
	const a = mkItem({ attachmentContentType: type, attachmentFilename: 'f', attachmentLinkMode: 0 });
	const dir = path.join(tmp, a.key);
	fs.mkdirSync(dir);
	a.filePath = path.join(dir, 'file');
	fs.writeFileSync(a.filePath, 'x');
	if (cacheText !== null) fs.writeFileSync(path.join(dir, '.zotero-ft-cache'), cacheText);
	a.parentItemID = parent.id; a.parentItem = parent; parent.children.push(a);
	return a;
}
const p1 = mkItem({ fields: { title: 'Upstairs, Downstairs', date: '2002' }, creators: [
	{ firstName: 'David', lastName: 'Autor', creatorTypeID: 8 }, { firstName: 'Frank', lastName: 'Levy', creatorTypeID: 8 },
	{ firstName: 'Richard', lastName: 'Murnane', creatorTypeID: 8 }] });
const pdf1 = attach(p1, 'application/pdf',
	'Cover\nJSTOR is a not-for-profit service.\nYour use of the JSTOR archive indicates your acceptance of the Terms & Conditions of Use, available at\nhttps://about.jstor.org/terms\n\n\f' +
	'Computers substitute for routine tasks.\n\n\fManagement reshaped the jobs that computers left.\n\n\fThe bank.');
const p2 = mkItem({ fields: { title: 'Clerks', date: '1975' }, creators: [{ firstName: 'H', lastName: 'Braverman', creatorTypeID: 8 }] });
attach(p2, 'application/pdf', 'Keypunch operators and computers in the office.');
const note = mkItem({ isNoteItem: true });
const collection = { id: 77, name: 'Computing and work', deleted: false, getChildItems: () => [p1, p2, note], getDescendents: () => [] };

// ---- Zotero mock --------------------------------------------------------------
const calls = [];
const menus = [];
function fakeWindow() {
	const tabs = [];
	const win = {
		MozXULElement: { insertFTLIfNeeded: (f) => calls.push('ftl ' + f) },
		document: {
			querySelector: () => null,
			createXULElement: (tag) => {
				const node = { tag, attrs: {}, style: {}, setAttribute(k, v) { this.attrs[k] = v; } };
				if (tag === 'iframe') {
					node.contentWindow = {
						document: { readyState: 'complete' },
						ZConcordance: {
							attach: async (host) => { node.host = host; },
							reload: async () => calls.push('page reload'),
						},
					};
				}
				return node;
			},
		},
		Zotero_Tabs: {
			selectedID: 'zotero-pane',
			getState: () => [{ type: 'library' }, { type: 'zconcordance' }],
			add(opts) {
				const container = { style: {}, children: [], append(n) { this.children.push(n); } };
				tabs.push({ opts, container });
				calls.push('tab add ' + opts.type);
				return { id: 'tab-' + tabs.length, container };
			},
			select: (id) => calls.push('tab select ' + id),
			rename: (id, t) => calls.push('tab rename ' + t),
			close: (id) => calls.push('tab close ' + id),
		},
		ZoteroPane: {
			itemsView: { getSortedItems: () => [p2, note] },
			getCollectionTreeRows: () => [{ getName: () => 'My Library' }],
			selectItems: (ids) => calls.push('select ' + ids.join(',')),
			viewAttachment: (id) => calls.push('view ' + id),
		},
	};
	win._tabs = tabs;
	return win;
}
const win = fakeWindow();

global.Zotero = {
	debug: () => {}, logError: (e) => { throw e; },
	Prefs: { get: (k) => (k === 'recursiveCollections' ? false : undefined), set: (k, v) => calls.push(`pref ${k}=${v}`) },
	Promise: { delay: (ms) => new Promise((r) => setTimeout(r, ms)) },
	getMainWindows: () => [win], getMainWindow: () => win,
	MenuManager: { registerMenu: (m) => menus.push(m) },
	PreferencePanes: { register: async () => {} },
	Items: {
		get: (ids) => (Array.isArray(ids) ? ids.map((i) => registry.get(i)) : registry.get(ids)),
		getAsync: async (ids) => ids.map((i) => registry.get(i)),
		loadDataTypes: async () => {},
	},
	Collections: { get: (id) => (id === 77 ? collection : null) },
	Attachments: { LINK_MODE_LINKED_URL: 3 },
	Fulltext: {
		INDEX_STATE_UNINDEXED: 1, INDEX_STATE_PARTIAL: 2, INDEX_STATE_INDEXED: 3, INDEX_STATE_QUEUED: 4,
		isCachedMIMEType: (t) => ['application/pdf', 'text/html', 'application/epub+zip'].includes(t),
		getIndexedState: async () => 3,
		indexItems: async () => {},
		getItemCacheFile: (a) => ({ path: path.join(tmp, a.key, '.zotero-ft-cache') }),
	},
	File: { getContentsAsync: async (p) => fs.readFileSync(p, 'utf8') },
	Date: { strToDate: (s) => ({ year: parseInt(s, 10) }) },
	CreatorTypes: { getPrimaryIDForType: () => 8 },
	ItemTypes: { getName: () => 'journalArticle' },
	API: { getLibraryPrefix: () => 'library' },
	Reader: { open: async (id, loc) => calls.push(`reader open ${id} ${JSON.stringify(loc)}`) },
};
global.IOUtils = { exists: async (p) => fs.existsSync(p) };
global.Services = {
	scriptloader: { loadSubScriptWithOptions: (url) => vm.runInThisContext(fs.readFileSync(url, 'utf8'), { filename: url }) },
	io: { newURI: (u) => u },
};
global.Components = {
	classes: { '@mozilla.org/addons/addon-manager-startup;1': { getService: () => ({ registerChrome: (m, list) => { calls.push('chrome ' + list[0][1]); return { destruct: () => calls.push('chrome destruct') }; } }) } },
	interfaces: {},
};

vm.runInThisContext(fs.readFileSync(path.join(root, 'bootstrap.js'), 'utf8'), { filename: 'bootstrap.js' });

(async () => {
	startup({ id: 'zotero-concordance@alfredhw.com', version: '1.0.0', rootURI: root + '/' });
	assert(calls.includes('chrome zotero-concordance'));
	assert.deepStrictEqual(menus.map((m) => m.target), ['main/menubar/view', 'main/library/item', 'main/library/collection']);
	assert.deepStrictEqual(win.Zotero_Tabs.getState().map((t) => t.type), ['library'], 'tab kept out of session state');

	// Right-click a collection -> Open in Concordance
	const colMenu = menus[2].menus[0];
	colMenu.onCommand({ target: { ownerDocument: { defaultView: win } } }, { collectionTreeRows: [{ isCollection: () => true, ref: { id: 77 } }] });
	await new Promise((r) => setTimeout(r, 120));
	const iframe = win._tabs[0].container.children[0];
	assert.strictEqual(iframe.attrs.src, 'chrome://zotero-concordance/content/concordance.html');
	const host = iframe.host;
	assert(host, 'page was attached');

	const payload = JSON.parse(await host.loadCorpus());
	assert.strictEqual(payload.source.label, 'Computing and work');
	assert.deepStrictEqual(payload.docs.map((d) => d.authorShort), ['Autor et al.', 'Braverman']);
	assert.strictEqual(payload.docs[0].openUri, `zotero://open-pdf/library/items/${pdf1.key}`);
	assert(calls.includes('tab rename Concordance: Computing and work'));

	const corpus = E.prepareCorpus(payload.docs);
	const r = E.search(corpus, 'computers');
	const autor = r.hits.filter((h) => corpus.docs[h.doc].authorShort === 'Autor et al.');
	assert.deepStrictEqual(autor.map((h) => h.page), [1, 2], 'pages after the JSTOR cover');
	console.log('hits:', r.hits.map((h) => `${corpus.docs[h.doc].label} p.${h.page === null ? '-' : h.page + 1}`).join(' | '));

	// Clicking a line opens the PDF at that page
	await host.openAt(pdf1.id, 2);
	assert(calls.includes(`reader open ${pdf1.id} {"pageIndex":2}`));
	host.selectItem(p1.id);
	assert(calls.includes('select ' + p1.id));

	// Prefs are whitelisted
	host.setPref('measure', 'docs');
	host.setPref('evil', 'x');
	assert(calls.includes('pref extensions.zotero-concordance.measure=docs'));
	assert(!calls.some((c) => c.includes('evil')));

	// Tooltip descriptions
	assert.deepStrictEqual(JSON.parse(host.describeSource()), { kind: 'collections', label: 'Computing and work', count: null });
	assert.deepStrictEqual(JSON.parse(host.describeLibraryView()), { label: 'My Library', count: 1 }, 'notes are not counted');

	// View menu while the tab is open: re-targets the same tab to the library view
	menus[0].menus[1].onCommand({ target: { ownerDocument: { defaultView: win } } });
	assert(calls.includes('page reload'));
	const p2load = JSON.parse(await host.loadCorpus());
	assert.strictEqual(p2load.source.label, 'My Library');
	assert.deepStrictEqual(p2load.docs.map((d) => d.title), ['Clerks']);
	assert.strictEqual(win._tabs.length, 1, 'no second tab');
	assert.deepStrictEqual(JSON.parse(host.describeSource()), { kind: 'view', label: 'My Library', count: 1 });

	shutdown({}, 4);
	assert(calls.includes('tab close tab-1') && calls.includes('chrome destruct'));
	console.log('\nBootstrap mock test passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
