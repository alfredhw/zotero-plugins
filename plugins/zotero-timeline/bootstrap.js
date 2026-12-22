/* Zotero Timeline — bootstrap.js
 *
 * Runs in Zotero 11 (Firefox 153 platform) and Zotero 10 (Firefox 140). Uses:
 *   - Zotero.MenuManager for menus (Zotero 8+), with Fluent labels from locale/
 *   - Zotero_Tabs.add() for the timeline tab
 *   - a docked pane under the items list (#zotero-items-pane-container)
 *   - Zotero.Notifier + itemsView events for live updates
 *   - plural selection APIs only (ZoteroPane.getCollectionTreeRows(), etc.); the
 *     singular getters throw in Zotero 10 when several rows are selected
 *
 * "Library" below means one library tab's view. A Zotero 11 window can have any number
 * of them, including none, so docks and items-list listeners belong to a library, not to
 * the window. In Zotero 10 there is exactly one, and ZoteroPane itself stands in for it
 * (it has the same itemsView and getCollectionTreeRows()).
 *
 * The timeline itself is content/timeline.html, loaded as a chrome:// page in an
 * iframe. Each frame gets a small "host" object (see makeHost) for talking to Zotero.
 */

/* global Zotero, Services, ChromeUtils, IOUtils, Components */

var chromeHandle = null;

const TAB_TYPE = 'ztimeline';
const PREF = 'extensions.zotero-timeline.';
const PAGE_URL = 'chrome://zotero-timeline/content/timeline.html';
const FTL_FILE = 'zotero-timeline.ftl';

var ZoteroTimeline = {
	id: null,
	version: null,
	rootURI: null,
	notifierID: null,
	windows: new Map(), // main window -> per-window record

	log(msg) {
		Zotero.debug('[Zotero-Timeline] ' + msg);
	},

	// ------------------------------------------------------------------
	// Lifecycle
	// ------------------------------------------------------------------

	init({ id, version, rootURI }) {
		this.id = id;
		this.version = version;
		this.rootURI = rootURI;
		Zotero.ZoteroTimeline = this;
		this.registerMenus();
		this.notifierID = Zotero.Notifier.registerObserver(
			{ notify: (event, type, ids, extraData) => this.onNotify(event, type, ids, extraData) },
			['item', 'item-tag', 'collection-item', 'collection', 'trash'],
			'zoteroTimeline'
		);
		this.log('Initialized ' + version);
	},

	shutdown(isAppShutdown) {
		if (this.notifierID) {
			Zotero.Notifier.unregisterObserver(this.notifierID);
			this.notifierID = null;
		}
		for (const win of [...this.windows.keys()]) {
			this.onMainWindowUnload(win, { isAppShutdown });
		}
		// Menus registered with Zotero.MenuManager are removed automatically
		// when the plugin shuts down.
		delete Zotero.ZoteroTimeline;
	},

	onMainWindowLoad(win) {
		if (this.windows.has(win)) return;
		this.windows.set(win, { win, tab: null, libraries: new Map() });
		win.MozXULElement.insertFTLIfNeeded(FTL_FILE);
		this.patchTabs(win);
		if (this.hasLibraryViews(win)) {
			// Views that already exist when the plugin is installed or enabled.
			// Later ones arrive through onLibraryViewLoad().
			for (const library of this.librariesOf(win)) this.onLibraryLoad(win, library);
		}
		else {
			// Zotero 10: wait for the items list
			this.whenItemsViewReady(win).then(() => {
				if (this.windows.has(win)) this.onLibraryLoad(win, win.ZoteroPane);
			});
		}
	},

	onMainWindowUnload(win, { isAppShutdown = false, windowClosing = false } = {}) {
		const rec = this.windows.get(win);
		if (!rec) return;
		try {
			for (const library of [...rec.libraries.keys()]) this.onLibraryUnload(win, library);
			if (rec.tab) {
				try {
					const tabs = win.Zotero_Tabs;
					// Don't leave a window with no tabs at all when the plugin is turned off
					if (!windowClosing && !isAppShutdown && tabs.numTabs === 1) this.selectLibraryTab(win);
					tabs.close(rec.tab.tabID, { skipHistory: true, skipWindowClose: true });
				}
				catch (e) { this.log('Could not close tab: ' + e); }
				rec.tab = null;
			}
			// On app shutdown keep the session-state filter in place, so the
			// timeline tab is never written into the saved session.
			if (!isAppShutdown) this.unpatchTabs(win);
			const link = win.document.querySelector(`link[href="${FTL_FILE}"]`);
			if (link) link.remove();
		}
		catch (e) {
			Zotero.logError(e);
		}
		this.windows.delete(win);
	},

	onLibraryLoad(win, library) {
		const rec = this.windows.get(win);
		if (!rec || !library || rec.libraries.has(library)) return;
		const lib = { library, dock: null, listeners: null };
		rec.libraries.set(library, lib);
		this.attachLibraryListeners(rec, lib);
		if (this.getPref('dockOpen', false)) this.openDock(rec, lib);
	},

	onLibraryUnload(win, library) {
		const rec = this.windows.get(win);
		const lib = rec && rec.libraries.get(library);
		if (!lib) return;
		this.closeDock(lib);
		this.detachLibraryListeners(lib);
		rec.libraries.delete(library);
	},

	// ------------------------------------------------------------------
	// Library views (Zotero 11), or ZoteroPane itself (Zotero 10)
	// ------------------------------------------------------------------

	hasLibraryViews(win) {
		return !!(win.ZoteroPane && win.ZoteroPane.libraryViews);
	},

	librariesOf(win) {
		if (this.hasLibraryViews(win)) return win.ZoteroPane.libraryViews.filter(v => v.loaded);
		return win.ZoteroPane && win.ZoteroPane.itemsView ? [win.ZoteroPane] : [];
	},

	/** The library whose items list a "follow" timeline shows. Null if the window has none. */
	activeLibrary(win) {
		if (this.hasLibraryViews(win)) return win.ZoteroPane.libraryView;
		return win.ZoteroPane || null;
	},

	isLibraryVisible(win, library) {
		if (this.hasLibraryViews(win)) return library.isVisible;
		return win.Zotero_Tabs.selectedID === 'zotero-pane';
	},

	selectLibraryTab(win) {
		const tabs = win.Zotero_Tabs;
		// selectLibraryTab() opens a library tab if the window has none
		if (tabs.selectLibraryTab) tabs.selectLibraryTab();
		else tabs.select('zotero-pane');
	},

	async whenItemsViewReady(win) {
		for (let i = 0; i < 100; i++) {
			if (win.ZoteroPane && win.ZoteroPane.itemsView && win.ZoteroPane.collectionsView) {
				try { await win.ZoteroPane.itemsView.waitForLoad(); } catch (e) {}
				return;
			}
			await Zotero.Promise.delay(100);
		}
	},

	// Custom tab types aren't known to Zotero's session restore, which would fail
	// on them at next startup. Keep our tab out of the saved state, and let
	// "Reopen Closed Tab" bring it back.
	patchTabs(win) {
		const tabs = win.Zotero_Tabs;
		if (!tabs || tabs.__ztOrigGetState) return;
		const orig = tabs.getState;
		tabs.__ztOrigGetState = orig;
		tabs.getState = function () {
			return orig.apply(this, arguments).filter(t => t.type !== TAB_TYPE);
		};
		if (tabs.tabHooks && tabs.tabHooks.undoClose) {
			tabs.tabHooks.undoClose[TAB_TYPE] = async () => {
				win.setTimeout(() => this.openTab(win, { kind: 'follow' }), 0);
			};
		}
	},

	unpatchTabs(win) {
		const tabs = win.Zotero_Tabs;
		if (!tabs || !tabs.__ztOrigGetState) return;
		tabs.getState = tabs.__ztOrigGetState;
		delete tabs.__ztOrigGetState;
		if (tabs.tabHooks && tabs.tabHooks.undoClose) {
			delete tabs.tabHooks.undoClose[TAB_TYPE];
		}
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
			menuID: 'zotero-timeline-view',
			pluginID: this.id,
			target: 'main/menubar/view',
			menus: [
				{ menuType: 'separator' },
				{
					menuType: 'menuitem',
					l10nID: 'zotero-timeline-menu-open',
					onCommand: (event) => this.openTab(winOf(event), { kind: 'follow' }),
				},
				{
					menuType: 'menuitem',
					l10nID: 'zotero-timeline-menu-dock',
					l10nArgs: JSON.stringify({ docked: 'no' }),
					onShowing: (event, context) => {
						const rec = this.windows.get(winOf(event));
						context.setL10nArgs(JSON.stringify({ docked: rec && this.isDocked(rec) ? 'yes' : 'no' }));
					},
					onCommand: (event) => this.toggleDock(winOf(event)),
				},
			],
		});

		Zotero.MenuManager.registerMenu({
			menuID: 'zotero-timeline-items',
			pluginID: this.id,
			target: 'main/library/item',
			menus: [
				{
					menuType: 'menuitem',
					l10nID: 'zotero-timeline-menu-items',
					onShowing: (event, context) => {
						const items = context.items || [];
						context.setVisible(items.some(i => i.isRegularItem()));
					},
					onCommand: (event, context) => {
						const ids = (context.items || []).filter(i => i.isRegularItem()).map(i => i.id);
						if (ids.length) this.openTab(winOf(event), { kind: 'pinned', type: 'items', ids });
					},
				},
			],
		});

		Zotero.MenuManager.registerMenu({
			menuID: 'zotero-timeline-collection',
			pluginID: this.id,
			target: 'main/library/collection',
			menus: [
				{
					menuType: 'menuitem',
					l10nID: 'zotero-timeline-menu-collection',
					onCommand: (event, context) => {
						const rows = context.collectionTreeRows || [];
						const ids = rows.filter(r => r.isCollection()).map(r => r.ref.id);
						const win = winOf(event);
						if (ids.length) this.openTab(win, { kind: 'pinned', type: 'collections', ids });
						else this.openTab(win, { kind: 'follow' });
					},
				},
			],
		});
	},

	// ------------------------------------------------------------------
	// Tab
	// ------------------------------------------------------------------

	openTab(win, source) {
		const rec = this.windows.get(win);
		if (!rec) return;
		if (rec.tab) {
			rec.tab.source = source;
			win.Zotero_Tabs.select(rec.tab.tabID);
			this.refreshView(rec.tab, { now: true });
			return;
		}
		const { id, container } = win.Zotero_Tabs.add({
			type: TAB_TYPE,
			title: 'Timeline',
			data: {},
			select: true,
			onClose: () => {
				if (rec.tab && rec.tab.tabID === id) {
					rec.tab.destroyed = true;
					try { if (rec.tab.timer) win.clearTimeout(rec.tab.timer); } catch (e) {}
					rec.tab = null;
				}
			},
		});
		container.style.display = 'flex';
		container.style.flexDirection = 'column';
		const view = this.createView(win, 'tab', container, source);
		view.tabID = id;
		rec.tab = view;
		container.addEventListener('tab-selection-change', (e) => {
			if (!e.detail || !e.detail.selected) return;
			// Another library tab may have become the active one since the last refresh
			const moved = view.source.kind === 'follow' && view.followed !== this.activeLibrary(win);
			if (view.stale || moved) this.refreshView(view, { now: true });
		});
	},

	isViewVisible(view) {
		try {
			if (view.kind === 'dock') return this.isLibraryVisible(view.win, view.library);
			return view.win.Zotero_Tabs.selectedID === view.tabID;
		}
		catch (e) { return true; }
	},

	// ------------------------------------------------------------------
	// Dock (under the items list, one in each library tab)
	// ------------------------------------------------------------------

	isDocked(rec) {
		return [...rec.libraries.values()].some(lib => lib.dock);
	},

	toggleDock(win) {
		const rec = this.windows.get(win);
		if (!rec) return;
		this.setDocked(rec, !this.isDocked(rec));
	},

	setDocked(rec, docked) {
		this.setPref('dockOpen', docked);
		for (const lib of rec.libraries.values()) {
			if (docked) this.openDock(rec, lib);
			else this.closeDock(lib);
		}
	},

	openDock(rec, lib) {
		if (lib.dock) return;
		const { win } = rec;
		const { library } = lib;
		const doc = win.document;
		// Only a window's first library tab has the plain element IDs in Zotero 11
		const parent = library.getElement
			? library.getElement('zotero-items-pane-container')
			: doc.getElementById('zotero-items-pane-container');
		if (!parent) {
			this.log('Items pane container not found; cannot dock');
			return;
		}
		const splitter = doc.createXULElement('splitter');
		splitter.className = 'zotero-timeline-dock-splitter';
		splitter.setAttribute('orient', 'vertical');
		splitter.setAttribute('resizebefore', 'closest');
		splitter.setAttribute('resizeafter', 'closest');
		const box = doc.createXULElement('vbox');
		box.className = 'zotero-timeline-dock';
		const height = Math.max(140, this.getPref('dockHeight', 260));
		// XUL splitters resize their neighbours through the height attribute,
		// so size the box with the attribute rather than an inline style
		box.setAttribute('height', String(height));
		box.style.minHeight = '120px';
		box.style.flexShrink = '0';
		box.style.borderTop = '1px solid var(--fill-quinary, #ddd)';
		parent.append(splitter, box);

		const saveHeight = () => {
			const h = Math.round(box.getBoundingClientRect().height);
			if (h >= 100) this.setPref('dockHeight', h);
		};
		splitter.addEventListener('mouseup', saveHeight);
		splitter.addEventListener('command', saveHeight);

		const view = this.createView(win, 'dock', box, { kind: 'follow' }, library);
		// Catch up when a library tab in the background is shown again
		const tabContent = parent.closest('tab-content');
		const onTabChange = (e) => {
			if (e.detail && e.detail.selected && view.stale) this.refreshView(view, { now: true });
		};
		if (tabContent) tabContent.addEventListener('tab-selection-change', onTabChange);
		view.dockEls = { splitter, box, saveHeight, tabContent, onTabChange };
		lib.dock = view;
	},

	closeDock(lib) {
		if (!lib.dock) return;
		const { splitter, box, saveHeight, tabContent, onTabChange } = lib.dock.dockEls;
		try { saveHeight(); } catch (e) {}
		if (tabContent) tabContent.removeEventListener('tab-selection-change', onTabChange);
		this.destroyView(lib.dock);
		splitter.remove();
		box.remove();
		lib.dock = null;
	},

	// Switch between tab and dock from the timeline's own button
	async swapPlacement(view) {
		const { win } = view;
		const rec = this.windows.get(win);
		if (!rec) return;
		if (view.kind === 'dock') {
			this.setDocked(rec, false);
			this.openTab(win, { kind: 'follow' });
		}
		else {
			// Show the library before closing our tab: closing a window's last tab
			// closes the window in Zotero 11
			this.selectLibraryTab(win);
			this.setDocked(rec, true);
			win.Zotero_Tabs.close(view.tabID, { skipHistory: true });
		}
	},

	// ------------------------------------------------------------------
	// Views (one per tab or dock, each an iframe with the timeline page)
	// ------------------------------------------------------------------

	createView(win, kind, container, source, library = null) {
		const doc = win.document;
		const iframe = doc.createXULElement('iframe');
		iframe.setAttribute('flex', '1');
		iframe.setAttribute('src', PAGE_URL);
		iframe.style.border = '0';
		iframe.style.minHeight = '0';
		container.append(iframe);
		const view = {
			win, kind, iframe, source,
			library, // the library a dock belongs to
			followed: null, // the library a 'follow' view last read
			tabID: null,
			ready: false,
			stale: false,
			timer: null,
			destroyed: false,
		};
		this.waitForPage(view);
		return view;
	},

	destroyView(view) {
		view.destroyed = true;
		try { if (view.timer) view.win.clearTimeout(view.timer); } catch (e) {}
		try { view.iframe.remove(); } catch (e) {}
	},

	async waitForPage(view) {
		for (let i = 0; i < 200 && !view.destroyed; i++) {
			const cw = view.iframe.contentWindow;
			if (cw && cw.ZTimeline && cw.document.readyState === 'complete') {
				view.ready = true;
				try {
					await cw.ZTimeline.attach(this.makeHost(view));
					this.updateTabTitle(view);
				}
				catch (e) {
					Zotero.logError(e);
				}
				return;
			}
			await Zotero.Promise.delay(50);
		}
		if (!view.destroyed) this.log('Timeline page did not load');
	},

	refreshView(view, { now = false } = {}) {
		if (!view || view.destroyed || !view.ready) return;
		if (!this.isViewVisible(view)) {
			view.stale = true;
			return;
		}
		if (view.timer) view.win.clearTimeout(view.timer);
		const run = async () => {
			view.timer = null;
			view.stale = false;
			try {
				const cw = view.iframe.contentWindow;
				if (cw && cw.ZTimeline) await cw.ZTimeline.refresh();
				this.updateTabTitle(view);
			}
			catch (e) {
				Zotero.logError(e);
			}
		};
		if (now) run();
		else view.timer = view.win.setTimeout(run, 300);
	},

	viewsOf(rec) {
		return [rec.tab, ...[...rec.libraries.values()].map(lib => lib.dock)].filter(Boolean);
	},

	/** The views that show a given library: its dock, and the tab if that library is active. */
	viewsShowing(rec, library) {
		const lib = rec.libraries.get(library);
		const out = lib && lib.dock ? [lib.dock] : [];
		if (rec.tab && library === this.activeLibrary(rec.win)) out.push(rec.tab);
		return out;
	},

	allViews() {
		const out = [];
		for (const rec of this.windows.values()) out.push(...this.viewsOf(rec));
		return out;
	},

	updateTabTitle(view) {
		if (view.kind !== 'tab' || !view.tabID) return;
		const label = view.lastLabel;
		try {
			view.win.Zotero_Tabs.rename(view.tabID, label ? `Timeline: ${label}` : 'Timeline');
		}
		catch (e) {}
	},

	// ------------------------------------------------------------------
	// Live updates
	// ------------------------------------------------------------------

	onNotify(event, type, ids, extraData) {
		if (event === 'refresh' || event === 'redraw') return;
		for (const view of this.allViews()) {
			this.refreshView(view);
		}
	},

	attachLibraryListeners(rec, lib) {
		const { library } = lib;
		const itemsView = library.itemsView;
		if (lib.listeners || !itemsView) return;
		const onRefresh = () => {
			for (const view of this.viewsShowing(rec, library)) {
				if (view.source.kind === 'follow') this.refreshView(view);
			}
		};
		const onSelect = () => {
			let ids = [];
			try { ids = itemsView.getSelectedItems(true); } catch (e) {}
			for (const view of this.viewsShowing(rec, library)) {
				if (!view.ready) continue;
				try { view.iframe.contentWindow.ZTimeline.setLibrarySelection(ids); }
				catch (e) {}
			}
		};
		if (itemsView.onRefresh) itemsView.onRefresh.addListener(onRefresh);
		if (itemsView.onSelect) itemsView.onSelect.addListener(onSelect);
		lib.listeners = { itemsView, onRefresh, onSelect };
	},

	detachLibraryListeners(lib) {
		if (!lib.listeners) return;
		const { itemsView, onRefresh, onSelect } = lib.listeners;
		try { if (itemsView.onRefresh) itemsView.onRefresh.removeListener(onRefresh); } catch (e) {}
		try { if (itemsView.onSelect) itemsView.onSelect.removeListener(onSelect); } catch (e) {}
		lib.listeners = null;
	},

	// ------------------------------------------------------------------
	// Host bridge given to each timeline page
	// ------------------------------------------------------------------

	makeHost(view) {
		const self = this;
		const win = view.win;
		return {
			mode: view.kind,
			getPrefs() {
				return {
					displayMode: self.getPref('displayMode', 'author-title'),
					colorMode: self.getPref('colorMode', 'author'),
					dateSource: self.getPref('dateSource', 'published'),
				};
			},
			setPref(key, value) {
				if (['displayMode', 'colorMode', 'dateSource'].includes(key)) self.setPref(key, String(value));
			},
			async getPayload() {
				const payload = await self.buildPayload(view);
				view.lastLabel = payload.source.label;
				return JSON.stringify(payload);
			},
			getLibrarySelection() {
				try { return (view.library || self.activeLibrary(win)).itemsView.getSelectedItems(true); }
				catch (e) { return []; }
			},
			selectInLibrary(ids) {
				const pane = win.ZoteroPane;
				if (view.kind === 'dock') {
					pane.selectItems(ids, { noTabSwitch: true, libraryView: view.library });
				}
				else {
					pane.selectItems(ids);
				}
			},
			openItems(ids) {
				const items = Zotero.Items.get(ids).filter(Boolean);
				if (items.length) win.ZoteroPane.viewItems(items);
			},
			addTag(ids) {
				return self.addTagPrompt(win, ids);
			},
			followLibrary() {
				view.source = { kind: 'follow' };
				self.refreshView(view, { now: true });
			},
			toggleDock() {
				self.swapPlacement(view);
			},
			saveFile(opts) {
				return self.saveFile(win, opts);
			},
			exportStandalone(snapshotJSON, name) {
				return self.exportStandalone(win, snapshotJSON, name);
			},
		};
	},

	// ------------------------------------------------------------------
	// Data
	// ------------------------------------------------------------------

	async itemsForSource(view) {
		const win = view.win;
		const src = view.source;
		let items = [];
		let label = '';

		if (src.kind === 'follow') {
			const library = view.library || this.activeLibrary(win);
			view.followed = library;
			const iv = library && library.itemsView;
			items = iv ? iv.getSortedItems() : [];
			let rows = [];
			try { rows = library.getCollectionTreeRows(); } catch (e) {}
			label = rows.map(r => r.getName()).join(', ');
			const filtered = rows.some(r => (r.searchText && r.searchText.length) || (r.tags && r.tags.size));
			if (filtered) label += ' (filtered)';
		}
		else if (src.type === 'items') {
			items = Zotero.Items.get(src.ids).filter(i => i && !i.deleted);
			label = `${items.length} selected item${items.length === 1 ? '' : 's'}`;
		}
		else if (src.type === 'collections') {
			const recursive = !!Zotero.Prefs.get('recursiveCollections');
			const names = [];
			const seen = new Set();
			for (const id of src.ids) {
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

		// Regular items only (no notes, attachments, annotations), no duplicates
		const out = [];
		const seen = new Set();
		for (const item of items) {
			if (!item || !item.isRegularItem() || seen.has(item.id)) continue;
			seen.add(item.id);
			out.push(item);
		}
		return { items: out, label };
	},

	async buildPayload(view) {
		const { items, label } = await this.itemsForSource(view);
		const max = this.getPref('maxItems', 5000);
		const total = items.length;
		const use = items.slice(0, max);
		if (use.length) {
			try { await Zotero.Items.loadDataTypes(use); }
			catch (e) { this.log('loadDataTypes: ' + e); }
		}
		const records = [];
		for (const item of use) {
			try { records.push(this.itemRecord(item)); }
			catch (e) {
				this.log(`Skipping item ${item.id}: ${e}`);
			}
		}
		return {
			source: { kind: view.source.kind, label },
			items: records,
			truncated: total > use.length ? { shown: use.length, total } : null,
		};
	},

	itemRecord(item) {
		const stripTags = s => String(s || '').replace(/<[^>]+>/g, '');
		const title = stripTags(item.getDisplayTitle ? item.getDisplayTitle() : item.getField('title')) || '[Untitled]';

		const all = item.getCreators();
		const primaryTypeID = Zotero.CreatorTypes.getPrimaryIDForType(item.itemTypeID);
		const primary = all.filter(c => c.creatorTypeID === primaryTypeID);
		const creators = primary.length ? primary : all;
		const last = c => c.lastName || c.name || '';
		const full = c => c.name || [c.firstName, c.lastName].filter(Boolean).join(' ');
		let authorShort = '';
		if (creators.length === 1) authorShort = last(creators[0]);
		else if (creators.length === 2) authorShort = `${last(creators[0])} & ${last(creators[1])}`;
		else if (creators.length > 2) authorShort = `${last(creators[0])} et al.`;

		const publication = (item.getField('publicationTitle', false, true) || '').trim();
		let abstract = (item.getField('abstractNote') || '').trim();
		if (abstract.length > 1500) abstract = abstract.slice(0, 1500) + '…';

		const attIDs = item.getAttachments();
		let hasAttachment = false;
		for (const att of Zotero.Items.get(attIDs)) {
			if (att && !att.deleted && att.isFileAttachment && att.isFileAttachment()) {
				hasAttachment = true;
				break;
			}
		}

		return {
			id: item.id,
			title,
			authorShort,
			authorKey: creators.length ? last(creators[0]) : '',
			creatorsText: creators.map(full).join('; '),
			itemType: Zotero.ItemTypes.getName(item.itemTypeID),
			itemTypeName: Zotero.ItemTypes.getLocalizedString(item.itemTypeID),
			publication: stripTags(publication),
			abstract,
			tags: item.getTags().map(t => t.tag),
			hasAttachment,
			dates: {
				published: this.parseDate(item.getField('date')),
				original: this.parseDate(this.originalDateOf(item)),
				added: this.parseAdded(item.dateAdded),
			},
		};
	},

	originalDateOf(item) {
		// Zotero 7+ has a real "Original Date" field on some item types
		try {
			const fieldID = Zotero.ItemFields.getID('originalDate');
			if (fieldID && Zotero.ItemFields.isValidForType(fieldID, item.itemTypeID)) {
				const v = item.getField('originalDate');
				if (v) return v;
			}
		}
		catch (e) {}
		// Otherwise the CSL convention in Extra: "original-date: 1274"
		const extra = item.getField('extra') || '';
		const m = extra.match(/^\s*original[- ]date\s*:\s*(.+?)\s*$/im);
		return m ? m[1] : '';
	},

	/**
	 * Parse a Zotero date string into a point on the timeline.
	 * Handles circa, BCE/CE, years before 100, and year ranges ("1274-1308").
	 * Returns { t, y, m, d, precision, circa, raw, endYear } or null.
	 * BCE years use historical numbering: "375 BC" -> y = -375.
	 */
	parseDate(raw) {
		if (!raw) return null;
		const str = String(raw).trim();
		if (!str) return null;

		const circa = /\b(c\.|ca\.|circa|approx\.?|about|around)\s*\d|\?|^\[.*\]$/i.test(str);
		let y = null, m = null, d = null, endYear = null;

		const bce = str.match(/(\d{1,5})\s*(?:B\.?\s?C\.?(?:\s?E\.?)?)(?![a-z])/i);
		const ce = str.match(/(?:\bA\.?\s?D\.?\s*(\d{1,4})\b)|(?:\b(\d{1,4})\s*(?:C\.?\s?E\.?|A\.?\s?D\.?)(?![a-z]))/i);
		const range = str.match(/^\s*(?:c\.\s*|ca\.\s*|circa\s*)?(\d{3,4})\s*[-–—\/]\s*(\d{2,4})\s*\??\s*$/);

		const century = str.match(/\b(\d{1,2})(?:st|nd|rd|th)\s+(?:century|cent\.|c\.)(\s*(?:B\.?\s?C\.?(?:\s?E\.?)?))?/i);
		if (century) {
			// "15th century" -> placed mid-century, labelled as a century
			const n = parseInt(century[1], 10);
			const mid = (n - 1) * 100 + 50;
			y = century[2] ? -mid : mid;
			const dt = new Date(Date.UTC(2000, 0, 1));
			dt.setUTCFullYear(y);
			return { t: dt.getTime(), y, m: null, d: null, precision: 'century', century: n, circa: true, raw: str, endYear: null };
		}
		if (bce) {
			y = -parseInt(bce[1], 10);
		}
		else if (ce) {
			y = parseInt(ce[1] || ce[2], 10);
		}
		else if (range && !(range[2].length <= 2 && parseInt(range[2], 10) <= 12)) {
			// "1274-1308" or "1274–1308": a span of years, not year-month
			y = parseInt(range[1], 10);
			let end = range[2];
			if (end.length < range[1].length) end = range[1].slice(0, range[1].length - end.length) + end;
			endYear = parseInt(end, 10);
		}
		else {
			const zd = Zotero.Date.strToDate(str);
			if (zd.year === undefined || zd.year === null || zd.year === '') return null;
			y = typeof zd.year === 'number' ? zd.year : parseInt(String(zd.year).replace(/[^0-9]/g, ''), 10);
			if (typeof zd.month === 'number' && zd.month >= 0 && zd.month < 12) m = zd.month;
			if (m !== null && typeof zd.day === 'number' && zd.day >= 1 && zd.day <= 31) d = zd.day;
		}
		if (!Number.isFinite(y) || Math.abs(y) > 9999) return null;

		// Build the time with setUTCFullYear so years 0–99 aren't read as 1900–1999
		const dt = new Date(Date.UTC(2000, m === null ? 0 : m, d === null ? 1 : d));
		dt.setUTCFullYear(y);
		return {
			t: dt.getTime(),
			y, m, d,
			precision: d !== null ? 'day' : (m !== null ? 'month' : 'year'),
			circa,
			raw: str,
			endYear,
		};
	},

	parseAdded(sql) {
		if (!sql) return null;
		const dt = Zotero.Date.sqlToDate(sql, true);
		if (!dt || isNaN(dt)) return null;
		return {
			t: Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()),
			y: dt.getFullYear(),
			m: dt.getMonth(),
			d: dt.getDate(),
			precision: 'day',
			circa: false,
			raw: sql,
			endYear: null,
		};
	},

	// ------------------------------------------------------------------
	// Actions
	// ------------------------------------------------------------------

	async addTagPrompt(win, ids) {
		const items = Zotero.Items.get(ids).filter(i => i && i.isRegularItem());
		if (!items.length) return;
		const input = { value: '' };
		const ok = Services.prompt.prompt(
			win,
			'Add Tag',
			items.length === 1 ? 'Tag to add to this item:' : `Tag to add to ${items.length} items:`,
			input, null, { value: false }
		);
		const tag = (input.value || '').trim();
		if (!ok || !tag) return;
		await Zotero.DB.executeTransaction(async () => {
			if (Zotero.UndoHistory && Zotero.UndoHistory.stageAction) {
				Zotero.UndoHistory.stageAction('undo-action-add-tag', { count: items.length });
			}
			for (const item of items) {
				if (item.addTag(tag)) await item.save();
			}
		});
	},

	async pickSavePath(win, { name, ext, filterTitle }) {
		const { FilePicker } = ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs');
		const fp = new FilePicker();
		fp.init(win, 'Save Timeline', fp.modeSave);
		fp.appendFilter(filterTitle || ext.toUpperCase(), '*.' + ext);
		fp.defaultString = name;
		fp.defaultExtension = ext;
		const rv = await fp.show();
		if (rv !== fp.returnOK && rv !== fp.returnReplace) return null;
		return fp.file;
	},

	async saveFile(win, opts) {
		const path = await this.pickSavePath(win, opts);
		if (!path) return false;
		if (opts.dataURL) {
			const b64 = opts.dataURL.slice(opts.dataURL.indexOf(',') + 1);
			const bin = win.atob(b64);
			const bytes = new Uint8Array(bin.length);
			for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
			await IOUtils.write(path, bytes);
		}
		else {
			await IOUtils.writeUTF8(path, opts.text || '');
		}
		return true;
	},

	async exportStandalone(win, snapshotJSON, name) {
		const base = 'chrome://zotero-timeline/content/';
		const [html, css, visCSS, visJS, js] = await Promise.all([
			'timeline.html', 'timeline.css', 'vendor/vis-timeline-graph2d.min.css',
			'vendor/vis-timeline-graph2d.min.js', 'timeline.js',
		].map(f => Zotero.File.getContentsFromURLAsync(base + f)));
		const safe = s => s.replace(/<\/(script|style)/gi, '<\\/$1');
		const data = snapshotJSON.replace(/</g, '\\u003c');
		const out = html
			.replace(/<!--ZT:STYLES-->[\s\S]*<!--\/ZT:STYLES-->/,
				() => `<style>${safe(visCSS)}</style>\n<style>${safe(css)}</style>`)
			.replace(/<!--ZT:SCRIPTS-->[\s\S]*<!--\/ZT:SCRIPTS-->/,
				() => `<script>window.ZT_STATIC = ${data};</script>\n<script>${safe(visJS)}</script>\n<script>${safe(js)}</script>`)
			.replace('<title>Timeline</title>', '<title>Zotero Timeline</title>');
		return this.saveFile(win, { name, ext: 'html', filterTitle: 'Web Page', text: out });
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
		['content', 'zotero-timeline', rootURI + 'content/'],
	]);

	ZoteroTimeline.init({ id, version, rootURI });
	for (const win of Zotero.getMainWindows()) {
		if (win.ZoteroPane) ZoteroTimeline.onMainWindowLoad(win);
	}
}

function shutdown(data, reason) {
	const isAppShutdown = reason === (typeof APP_SHUTDOWN !== 'undefined' ? APP_SHUTDOWN : 2);
	try {
		ZoteroTimeline.shutdown(isAppShutdown);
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
	ZoteroTimeline.onMainWindowLoad(window);
}

function onMainWindowUnload({ window }) {
	ZoteroTimeline.onMainWindowUnload(window, { windowClosing: true });
}

// Zotero 11: a library tab's view was created or is going away
function onLibraryViewLoad({ window, libraryView }) {
	ZoteroTimeline.onMainWindowLoad(window);
	ZoteroTimeline.onLibraryLoad(window, libraryView);
}

function onLibraryViewUnload({ window, libraryView }) {
	ZoteroTimeline.onLibraryUnload(window, libraryView);
}
