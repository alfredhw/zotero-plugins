// Uses each plugin the way a person would. Runs inside Zotero; see run.py.
const checks = [];
const check = async (name, f) => {
	try {
		let result = await f();
		checks.push({ name, ok: result === undefined || !!result, detail: result === false ? 'not as expected' : '' });
	}
	catch (e) {
		checks.push({ name, ok: false, detail: String(e) });
	}
};
const libraryTabs = () => (P.libraryViews ? P.libraryViews.map(v => v.tabID) : ['zotero-pane']);
const toLibrary = async () => { T.select(libraryTabs()[0]); await sleep(400); };
const tabOf = type => T._tabs.find(t => t.type === type);
const pageOf = tab => D.getElementById(tab.id).querySelector('iframe').contentWindow;
const root = () => P.libraryView || D;
const dock = (view = root()) => view.querySelector('.zotero-timeline-dock iframe')?.contentWindow;
const shown = page => page.document.querySelectorAll('.vis-item-content').length;
const button = (page, text) => [...page.document.querySelectorAll('button')].find(b => text.test(b.textContent));

W.resizeTo(1450, 900);
await until(() => P.itemsView?.collectionTreeRows?.length, 20000, 'the library');
let collection = new Zotero.Collection({ name: 'Rivers' });
await collection.saveTx();
let items = [];
for (let [title, date, author, pdf] of [
	['Mills of the Prairie', '1998', 'Jones', 'mills'],
	['Rivers and Memory', '2019-05-01', 'Smith', 'rivers'],
	['Ars generalis ultima', '1274-1308', 'Llull', null],
]) {
	let item = new Zotero.Item('book');
	item.setField('title', title);
	item.setField('date', date);
	item.setCreators([{ lastName: author, firstName: 'A.', creatorType: 'author' }]);
	item.setCollections([collection.id]);
	await item.saveTx();
	items.push(item);
	if (pdf) {
		let file = await Zotero.Attachments.importFromFile({ file: PathUtils.join(FIXTURES, pdf + '.pdf'), parentItemID: item.id });
		await Zotero.FullText.indexItems([file.id], { complete: true });
	}
}
await showCollection(collection);

const MENUS = [
	['items', ['Show in Timeline', 'Open in Concordance', 'Send to Voyant Tools', 'Find Data & Code']],
	['collections', ['Open in Timeline', 'Open in Concordance', 'Find Data & Code for These Items']],
	['menu_viewPopup', ['Timeline', 'Show Timeline Under Items', 'Concordance']],
	['menu_ToolsPopup', ['Send to Voyant Tools']],
];
for (let [where, wanted] of MENUS) {
	await check(`Menus: ${where}`, async () => {
		await toLibrary();
		await P.itemsView.selectItems([items[0].id, items[1].id]);
		let { labels } = await menu(where);
		let missing = wanted.filter(l => !labels.includes(l));
		if (missing.length) throw new Error('missing: ' + missing.join(', '));
	});
}

// ---- Timeline
await check('Timeline: opens for a collection', async () => {
	await toLibrary();
	await menu('collections', 'Open in Timeline');
	await until(() => tabOf('ztimeline') && shown(pageOf(tabOf('ztimeline'))) === 3, 10000, 'three items on the timeline');
});
await check('Timeline: docks under the items', async () => {
	button(pageOf(tabOf('ztimeline')), /Dock Below/).click();
	await until(() => dock() && shown(dock()) === 3 && !tabOf('ztimeline'), 10000, 'the dock');
});
await check('Timeline: a second library tab has its own dock', async () => {
	if (!P.newLibraryTab) return true; // Zotero 10
	P.newLibraryTab();
	await until(() => P.libraryViews.length === 2 && P.libraryViews[1].loaded, 15000, 'library tab');
	let view = P.libraryViews[1];
	await until(() => dock(view), 10000, 'its dock');
	T.close(view.tabID);
	await sleep(500);
	return !!dock(P.libraryViews[0]);
});
await check('Timeline: back to a tab, following the library', async () => {
	await toLibrary();
	await showCollection(collection);
	button(dock(), /Open in Tab/).click();
	await until(() => tabOf('ztimeline')?.title === 'Timeline: Rivers' && !dock(), 10000, 'the tab');
});

// ---- Concordance
await check('Concordance: finds words in PDFs', async () => {
	await toLibrary();
	await menu('collections', 'Open in Concordance');
	let page = await until(() => tabOf('zconcordance') && pageOf(tabOf('zconcordance')).ZConcordance && pageOf(tabOf('zconcordance')), 10000);
	await until(() => /2 documents/.test(page.document.body.innerText), 15000, 'documents');
	let box = page.document.querySelector('input[type=search], input[type=text]');
	box.value = 'river*, mill*';
	box.dispatchEvent(new page.Event('input', { bubbles: true }));
	if (box.form) box.form.requestSubmit();
	else box.dispatchEvent(new page.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	await until(() => /river\* \(7\)/.test(page.document.body.innerText), 10000, 'seven hits for river*');
});
await check('Concordance: opens the PDF at the page', async () => {
	await Zotero.ZoteroConcordance.openAt(W, items[0].getAttachments()[0], 1);
	await until(() => T.selectedType === 'reader', 15000, 'reader');
	T.close(T.selectedID);
});

// ---- Voyant
await check('Voyant: says where the text is going, and can be cancelled', async () => {
	let V = Zotero.ZoteroToVoyant, answer;
	setTimeout(() => { answer = V.confirmUpload(W, 2); }, 0);
	let dialog = await until(() => [...Services.wm.getEnumerator(null)].find(w => /commonDialog/.test(w.location.href) && w.document.readyState === 'complete' && w.document.documentElement.textContent.length), 10000, 'the notice');
	await sleep(500);
	let text = dialog.document.getElementById('infoBody').textContent;
	(dialog.document.querySelector('dialog') || dialog.document.documentElement).cancelDialog();
	await until(() => answer !== undefined, 5000, 'an answer');
	return answer === false && text.includes('2 selected items') && text.includes('voyant-tools.org');
});
await check('Voyant: sends the text to a local server without asking', async () => {
	Zotero.Prefs.set('extensions.zotero-to-voyant.voyantUrl', VOYANT, true);
	let launch = Zotero.launchURL, opened;
	Zotero.launchURL = url => { opened = url; };
	try {
		await toLibrary();
		await P.itemsView.selectItems([items[0].id, items[1].id]);
		await menu('items', 'Send to Voyant Tools');
		await until(() => opened, 20000, 'the corpus');
	}
	finally {
		Zotero.launchURL = launch;
	}
	return opened === VOYANT + '?corpus=test';
});

// ---- Data & Code Finder (no DOI, so it makes no web requests)
await check('Data & Code Finder: shows a repository, and still shows its buttons on coming back', async () => {
	items[2].setField('extra', 'Code: https://github.com/zotero/zotero');
	await items[2].saveTx();
	await toLibrary();
	await showCollection(collection);
	for (let i = 0; i < 2; i++) {
		await P.itemsView.selectItems([items[0].id]);
		await sleep(600);
		await P.itemsView.selectItems([items[2].id]);
		let section = await until(() => root().querySelector('item-pane-custom-section[data-pane*="data-code"]'));
		await sleep(600);
		await (P.libraryView || P).itemPane._itemDetails.scrollToPane(section.dataset.pane, 'instant');
		await until(() => /zotero\/zotero/.test(section.textContent) && /Add & relate/.test(section.textContent), 20000, 'result and button');
	}
});

// ---- Settings
await check('Settings: panes open and are filled in', async () => {
	let win = Zotero.Utilities.Internal.openPreferences('zotero-to-voyant-settings');
	win = await until(() => Services.wm.getMostRecentWindow('zotero:pref')?.Zotero_Preferences && Services.wm.getMostRecentWindow('zotero:pref'), 10000);
	for (let [label, id, count] of [['Voyant', 'zotero-to-voyant-prefs', 13], ['Concordance', 'zotero-concordance-prefs', 9], ['Data & Code', 'dcf-prefs', 5]]) {
		let pane = await until(() => [...win.Zotero_Preferences.panes.values()].find(p => p.rawLabel === label), 10000, label);
		await win.Zotero_Preferences.navigateToPane(pane.id);
		let box = await until(() => win.document.getElementById(id), 10000, id);
		await sleep(500);
		let controls = [...box.querySelectorAll('[preference]')];
		if (controls.length !== count) throw new Error(`${label}: ${controls.length} settings, not ${count}`);
		let empty = controls.filter(c => c.value === 'undefined' || (c.localName === 'menulist' && !c.selectedItem));
		if (empty.length) throw new Error(`${label}: nothing in ${empty.map(c => c.getAttribute('preference'))}`);
	}
	let max = win.document.querySelector('#zotero-concordance-prefs input[type=number]');
	max.value = '1500';
	max.dispatchEvent(new win.Event('change', { bubbles: true }));
	await sleep(200);
	let saved = Zotero.ZoteroConcordance.getPref('maxItems');
	win.close();
	return saved === 1500;
});

// Leave plugin tabs and the dock open for restart.js
Zotero.ZoteroTimeline.setPref('dockOpen', true);
Zotero.ZoteroTimeline.openTab(W, { kind: 'follow' });
Zotero.ZoteroConcordance.openTab(W, { type: 'view' });
await sleep(1500);
setTimeout(() => Zotero.Utilities.Internal.quit(), 300);
return checks;
