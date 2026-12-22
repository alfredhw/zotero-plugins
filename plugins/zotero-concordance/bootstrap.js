/* Zotero Concordance — bootstrap.js
 *
 * A keyword-in-context concordance and a words-over-time chart for the text
 * of Zotero items, in a Zotero tab.
 *
 * Runs in Zotero 11 and Zotero 10, and follows the same patterns as Zotero Timeline:
 *   - Zotero.MenuManager for menus, with Fluent labels from locale/
 *   - Zotero_Tabs.add() for the tab, kept out of the saved session
 *   - content/concordance.html loaded as a chrome:// page in an iframe, with a
 *     small "host" object for talking to Zotero (see makeHost)
 *
 * Reading and cleaning the text is done by zotero-text-layer.js, the same
 * engine the Zotero to Voyant plugin uses.
 */

/* global Zotero, Services, ChromeUtils, IOUtils, Components, ZoteroTextLayer */

var chromeHandle = null;

const TAB_TYPE = 'zconcordance';
const PREF = 'extensions.zotero-concordance.';
const PAGE_URL = 'chrome://zotero-concordance/content/concordance.html';
const FTL_FILE = 'zotero-concordance.ftl';
const PAGE_PREFS = ['measure', 'bucket', 'width', 'sort', 'caseSensitive'];

var ZoteroConcordance = {
	id: null,
	version: null,
	rootURI: null,
	windows: new Map(), // main window -> { win, tab }

	log(msg) {
		Zotero.debug('[Zotero-Concordance] ' + msg);
	},

	// ------------------------------------------------------------------
	// Lifecycle
	// ------------------------------------------------------------------

	init({ id, version, rootURI }) {
		this.id = id;
		this.version = version;
		this.rootURI = rootURI;
		// Zotero 11's platform refuses to load scripts from inside an .xpi without allowUnsafeURL
		Services.scriptloader.loadSubScriptWithOptions(rootURI + 'zotero-text-layer.js',
			{ target: globalThis, allowUnsafeURL: true });
		Zotero.ZoteroConcordance = this;
		this.registerMenus();
		Zotero.PreferencePanes.register({
			pluginID: this.id,
			id: 'zotero-concordance-settings',
			src: this.rootURI + 'preferences.xhtml',
			label: 'Concordance',
			image: this.rootURI + 'icon.png',
		}).catch(e => Zotero.logError(e));
		this.log('Initialized ' + version + ', text layer ' + ZoteroTextLayer.VERSION);
	},

	shutdown(isAppShutdown) {
		for (const win of [...this.windows.keys()]) this.onMainWindowUnload(win, { isAppShutdown });
		delete Zotero.ZoteroConcordance;
	},

	onMainWindowLoad(win) {
		if (this.windows.has(win)) return;
		this.windows.set(win, { win, tab: null });
		win.MozXULElement.insertFTLIfNeeded(FTL_FILE);
		this.patchTabs(win);
	},

	onMainWindowUnload(win, { isAppShutdown = false, windowClosing = false } = {}) {
		const rec = this.windows.get(win);
		if (!rec) return;
		try {
			if (rec.tab) {
				try {
					const tabs = win.Zotero_Tabs;
					// Don't leave a window with no tabs at all when the plugin is turned off
					if (!windowClosing && !isAppShutdown && tabs.numTabs === 1 && tabs.selectLibraryTab) tabs.selectLibraryTab();
					tabs.close(rec.tab.tabID, { skipHistory: true, skipWindowClose: true });
				}
				catch (e) { this.log('Could not close tab: ' + e); }
				rec.tab = null;
			}
			if (!isAppShutdown) this.unpatchTabs(win);
			const link = win.document.querySelector(`link[href="${FTL_FILE}"]`);
			if (link) link.remove();
		}
		catch (e) {
			Zotero.logError(e);
		}
		this.windows.delete(win);
	},

	// Zotero's session restore doesn't know custom tab types, so keep ours out
	// of the saved state (same approach as Zotero Timeline).
	patchTabs(win) {
		const tabs = win.Zotero_Tabs;
		if (!tabs || tabs.__zcOrigGetState) return;
		const orig = tabs.getState;
		tabs.__zcOrigGetState = orig;
		tabs.getState = function () {
			return orig.apply(this, arguments).filter((t) => t.type !== TAB_TYPE);
		};
	},

	unpatchTabs(win) {
		const tabs = win.Zotero_Tabs;
		if (!tabs || !tabs.__zcOrigGetState) return;
		tabs.getState = tabs.__zcOrigGetState;
		delete tabs.__zcOrigGetState;
	},

	// ------------------------------------------------------------------
	// Menus
	// ------------------------------------------------------------------

	registerMenus() {
		// ownerDocument.defaultView, not ownerGlobal: Zotero 11's platform dropped the latter
		const winOf = (event) => event?.target?.ownerDocument?.defaultView || Zotero.getMainWindow();
		if (!Zotero.MenuManager) {
			this.log('Zotero.MenuManager not available; menus not registered');
			return;
		}

		Zotero.MenuManager.registerMenu({
			menuID: 'zotero-concordance-view',
			pluginID: this.id,
			target: 'main/menubar/view',
			menus: [
				{ menuType: 'separator' },
				{
					menuType: 'menuitem',
					l10nID: 'zotero-concordance-menu-open',
					onCommand: (event) => this.openTab(winOf(event), { type: 'view' }),
				},
			],
		});

		Zotero.MenuManager.registerMenu({
			menuID: 'zotero-concordance-items',
			pluginID: this.id,
			target: 'main/library/item',
			menus: [
				{
					menuType: 'menuitem',
					l10nID: 'zotero-concordance-menu-items',
					onShowing: (event, context) => {
						const items = context.items || [];
						context.setVisible(items.some((i) => i.isRegularItem() || i.isAttachment()));
					},
					onCommand: (event, context) => {
						const ids = (context.items || []).filter((i) => i.isRegularItem() || i.isAttachment()).map((i) => i.id);
						if (ids.length) this.openTab(winOf(event), { type: 'items', ids, origin: 'selection' });
					},
				},
			],
		});

		Zotero.MenuManager.registerMenu({
			menuID: 'zotero-concordance-collection',
			pluginID: this.id,
			target: 'main/library/collection',
			menus: [
				{
					menuType: 'menuitem',
					l10nID: 'zotero-concordance-menu-collection',
					onCommand: (event, context) => {
						const rows = context.collectionTreeRows || [];
						const ids = rows.filter((r) => r.isCollection()).map((r) => r.ref.id);
						const win = winOf(event);
						if (ids.length) this.openTab(win, { type: 'collections', ids });
						else this.openTab(win, { type: 'view' });
					},
				},
			],
		});
	},

	// ------------------------------------------------------------------
	// Tab
	// ------------------------------------------------------------------

	/**
	 * source: { type: 'items', ids } | { type: 'collections', ids } | { type: 'view' }
	 * A 'view' source is turned into a fixed list of items when the tab opens,
	 * so the concordance doesn't re-read everything each time the library changes.
	 */
	openTab(win, source) {
		const rec = this.windows.get(win);
		if (!rec) return;
		source = this.freezeSource(win, source);
		if (rec.tab) {
			rec.tab.source = source;
			win.Zotero_Tabs.select(rec.tab.tabID);
			if (rec.tab.ready) {
				try { rec.tab.iframe.contentWindow.ZConcordance.reload(); }
				catch (e) { Zotero.logError(e); }
			}
			return;
		}
		const { id, container } = win.Zotero_Tabs.add({
			type: TAB_TYPE,
			title: 'Concordance',
			data: {},
			select: true,
			onClose: () => {
				if (rec.tab && rec.tab.tabID === id) {
					rec.tab.destroyed = true;
					rec.tab = null;
				}
			},
		});
		container.style.display = 'flex';
		container.style.flexDirection = 'column';
		const iframe = win.document.createXULElement('iframe');
		iframe.setAttribute('flex', '1');
		iframe.setAttribute('src', PAGE_URL);
		iframe.style.border = '0';
		iframe.style.minHeight = '0';
		container.append(iframe);
		const view = { win, iframe, source, tabID: id, ready: false, destroyed: false, progress: null, label: '' };
		rec.tab = view;
		this.waitForPage(view);
	},

	freezeSource(win, source) {
		if (source.type !== 'view') return source;
		const { items, label } = this.libraryView(win);
		return { type: 'items', ids: items.map((i) => i.id), label, origin: 'view' };
	},

	/** What the main items list is showing right now. */
	libraryView(win) {
		const pane = win.ZoteroPane;
		let items = [];
		try { items = pane.itemsView.getSortedItems(); } catch (e) {}
		let rows = [];
		try { rows = pane.getCollectionTreeRows(); } catch (e) {}
		let label = rows.map((r) => r.getName()).join(', ') || 'Library view';
		const filtered = rows.some((r) => (r.searchText && r.searchText.length) || (r.tags && r.tags.size));
		if (filtered) label += ' (filtered)';
		items = items.filter((i) => i && (i.isRegularItem() || i.isAttachment()));
		return { items, label };
	},

	async waitForPage(view) {
		for (let i = 0; i < 200 && !view.destroyed; i++) {
			const cw = view.iframe.contentWindow;
			if (cw && cw.ZConcordance && cw.document.readyState === 'complete') {
				view.ready = true;
				try { await cw.ZConcordance.attach(this.makeHost(view)); }
				catch (e) { Zotero.logError(e); }
				return;
			}
			await Zotero.Promise.delay(50);
		}
		if (!view.destroyed) this.log('Concordance page did not load');
	},

	updateTabTitle(view) {
		try { view.win.Zotero_Tabs.rename(view.tabID, view.label ? `Concordance: ${view.label}` : 'Concordance'); }
		catch (e) {}
	},

	// ------------------------------------------------------------------
	// Host bridge given to the page
	// ------------------------------------------------------------------

	makeHost(view) {
		const self = this;
		const win = view.win;
		return {
			mode: 'tab',
			initialQuery: '',
			getPrefs() {
				const out = {};
				for (const k of PAGE_PREFS) {
					const v = self.getPref(k, undefined);
					if (v !== undefined) out[k] = v;
				}
				return out;
			},
			setPref(key, value) {
				if (!PAGE_PREFS.includes(key)) return;
				if (typeof value === 'boolean') self.setPref(key, value);
				else self.setPref(key, String(value));
			},
			getProgress() {
				return JSON.stringify(view.progress);
			},
			async loadCorpus() {
				const payload = await self.buildCorpus(view);
				return JSON.stringify(payload);
			},
			openAt(attachmentID, pageIndex) {
				return self.openAt(win, attachmentID, pageIndex);
			},
			selectItem(itemID) {
				try { win.ZoteroPane.selectItems([itemID]); }
				catch (e) { Zotero.logError(e); }
			},
			async useLibraryView() {
				view.source = self.freezeSource(win, { type: 'view' });
			},
			// For the buttons' tooltips: what each would read.
			describeLibraryView() {
				const { items, label } = self.libraryView(win);
				return JSON.stringify({ label, count: items.length });
			},
			describeSource() {
				const s = view.source;
				const count = s.type === 'collections' ? null : s.ids.length;
				return JSON.stringify({ kind: s.type === 'collections' ? 'collections' : (s.origin || 'selection'), label: view.label || s.label || '', count });
			},
			saveFile(opts) {
				return self.saveFile(win, opts);
			},
		};
	},

	// ------------------------------------------------------------------
	// Data
	// ------------------------------------------------------------------

	itemsForSource(source) {
		let items = [];
		let label = source.label || '';
		if (source.type === 'items') {
			items = Zotero.Items.get(source.ids).filter((i) => i && !i.deleted);
			if (!label) label = `${items.length} selected item${items.length === 1 ? '' : 's'}`;
		}
		else if (source.type === 'collections') {
			const recursive = !!Zotero.Prefs.get('recursiveCollections');
			const names = [];
			const seen = new Set();
			for (const id of source.ids) {
				const col = Zotero.Collections.get(id);
				if (!col || col.deleted) continue;
				names.push(col.name);
				const cols = [col];
				if (recursive) {
					for (const d of col.getDescendents(false, 'collection')) {
						const sub = Zotero.Collections.get(d.id);
						if (sub && !sub.deleted) cols.push(sub);
					}
				}
				for (const c of cols) {
					for (const item of c.getChildItems(false)) {
						if (!seen.has(item.id)) {
							seen.add(item.id);
							items.push(item);
						}
					}
				}
			}
			label = names.join(', ') + (recursive ? ' (with subcollections)' : '');
		}
		items = items.filter((i) => i.isRegularItem() || i.isAttachment());
		return { items, label };
	},

	cleaningOptions() {
		const o = {};
		for (const key of Object.keys(ZoteroTextLayer.DEFAULT_CLEANING)) {
			o[key] = this.getPref('clean.' + key, ZoteroTextLayer.DEFAULT_CLEANING[key]);
		}
		return o;
	},

	async buildCorpus(view) {
		const { items, label } = this.itemsForSource(view.source);
		view.label = label;
		this.updateTabTitle(view);
		const max = this.getPref('maxItems', 2000);
		const use = items.slice(0, max);
		view.progress = { done: 0, total: use.length, title: '' };
		try { if (use.length) await Zotero.Items.loadDataTypes(use); }
		catch (e) { this.log('loadDataTypes: ' + e); }

		const { docs, skipped } = await ZoteroTextLayer.collectDocuments(use, {
			win: view.win,
			keepPageBreaks: true,
			onePerItem: this.getPref('onePerItem', true),
			reindexPartial: this.getPref('reindexPartial', true),
			cleaning: this.cleaningOptions(),
		}, (done, total, title) => {
			view.progress = { done, total, title };
		});
		view.progress = null;

		const out = docs.map((d) => {
			const att = Zotero.Items.get(d.attachmentID);
			let openUri = '';
			if (att && d.attachmentType === 'application/pdf') {
				let prefix = 'library';
				try { prefix = Zotero.API.getLibraryPrefix(att.libraryID); } catch (e) {}
				openUri = `zotero://open-pdf/${prefix}/items/${att.key}`;
			}
			const lastNames = (d.authors || []).map((a) => String(a).split(',')[0].trim()).filter(Boolean);
			const authorShort = lastNames.length === 1 ? lastNames[0]
				: lastNames.length === 2 ? `${lastNames[0]} & ${lastNames[1]}`
					: lastNames.length > 2 ? `${lastNames[0]} et al.` : '';
			return {
				title: d.title,
				authors: d.authors,
				authorShort,
				year: d.year,
				pubDate: d.pubDate,
				itemID: d.itemID,
				attachmentID: d.attachmentID,
				attachmentType: d.attachmentType,
				zoteroUri: d.extras.zoteroUri,
				openUri,
				text: d.text,
			};
		});
		const reindexed = docs.filter((d) => d.note && d.note.startsWith('re-indexed')).length;
		this.log(`Read ${out.length} documents from "${label}" (${skipped.length} skipped, ${reindexed} re-indexed)`);
		return {
			source: { label },
			itemCount: use.length,
			docs: out,
			skipped,
			reindexed,
			truncated: items.length > use.length ? { shown: use.length, total: items.length } : null,
		};
	},

	// ------------------------------------------------------------------
	// Actions
	// ------------------------------------------------------------------

	async openAt(win, attachmentID, pageIndex) {
		const att = Zotero.Items.get(attachmentID);
		if (!att) return;
		try {
			const readerTypes = ['application/pdf', 'application/epub+zip', 'text/html', 'application/xhtml+xml'];
			if (readerTypes.includes(att.attachmentContentType) && Zotero.Reader && Zotero.Reader.open) {
				const location = pageIndex >= 0 && att.attachmentContentType === 'application/pdf' ? { pageIndex } : null;
				await Zotero.Reader.open(attachmentID, location);
			}
			else {
				await win.ZoteroPane.viewAttachment(attachmentID);
			}
		}
		catch (e) {
			Zotero.logError(e);
		}
	},

	async saveFile(win, { name, ext, filterTitle, text }) {
		const { FilePicker } = ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs');
		const fp = new FilePicker();
		fp.init(win, 'Save', fp.modeSave);
		fp.appendFilter(filterTitle || ext.toUpperCase(), '*.' + ext);
		fp.defaultString = name;
		fp.defaultExtension = ext;
		const rv = await fp.show();
		if (rv !== fp.returnOK && rv !== fp.returnReplace) return false;
		await IOUtils.writeUTF8(fp.file, text || '');
		return true;
	},

	// ------------------------------------------------------------------
	// Prefs
	// ------------------------------------------------------------------

	getPref(key, fallback) {
		const v = Zotero.Prefs.get(PREF + key, true);
		return v === undefined ? fallback : v;
	},

	setPref(key, value) {
		Zotero.Prefs.set(PREF + key, value, true);
	},
};

// ----------------------------------------------------------------------
// Bootstrap entry points
// ----------------------------------------------------------------------

function install() {}

function uninstall() {}

function startup({ id, version, rootURI }) {
	const aomStartup = Components.classes['@mozilla.org/addons/addon-manager-startup;1']
		.getService(Components.interfaces.amIAddonManagerStartup);
	const manifestURI = Services.io.newURI(rootURI + 'manifest.json');
	chromeHandle = aomStartup.registerChrome(manifestURI, [
		['content', 'zotero-concordance', rootURI + 'content/'],
	]);

	ZoteroConcordance.init({ id, version, rootURI });
	for (const win of Zotero.getMainWindows()) {
		if (win.ZoteroPane) ZoteroConcordance.onMainWindowLoad(win);
	}
}

function shutdown(data, reason) {
	const isAppShutdown = reason === (typeof APP_SHUTDOWN !== 'undefined' ? APP_SHUTDOWN : 2);
	try {
		ZoteroConcordance.shutdown(isAppShutdown);
	}
	catch (e) {
		Zotero.logError(e);
	}
	if (chromeHandle) {
		chromeHandle.destruct();
		chromeHandle = null;
	}
}

function onMainWindowLoad({ window }) {
	ZoteroConcordance.onMainWindowLoad(window);
}

function onMainWindowUnload({ window }) {
	ZoteroConcordance.onMainWindowUnload(window, { windowClosing: true });
}
