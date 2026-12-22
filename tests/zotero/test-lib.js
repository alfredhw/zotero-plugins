// Put in front of every script given to "headless-zotero.sh run". The script runs with
// Zotero's full privileges in an async function, and whatever it returns is printed as JSON.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 10000, label = '') => {
	for (let end = Date.now() + ms; Date.now() < end; await sleep(100)) {
		try { let v = await f(); if (v) return v; } catch (e) {}
	}
	throw new Error(`timed out: ${label || f}`);
};
let W = Zotero.getMainWindow(), D = W.document, P = W.ZoteroPane, T = W.Zotero_Tabs;
const selectLibraryTab = () => (T.selectLibraryTab ? T.selectLibraryTab() : T.select('zotero-pane'));

// Three items in a "Test" collection. Returns { collection, items }.
const seed = async () => {
	let collection = new Zotero.Collection({ name: 'Test' });
	await collection.saveTx();
	let items = [];
	for (let [title, date] of [['Alpha', '1998'], ['Beta', '2019-05-01'], ['Gamma', '1274-1308']]) {
		let item = new Zotero.Item('book');
		item.setField('title', title);
		item.setField('date', date);
		item.setCollections([collection.id]);
		await item.saveTx();
		items.push(item);
	}
	return { collection, items };
};
const showCollection = async (collection, win = W) => {
	await until(() => win.ZoteroPane.itemsView?.collectionTreeRows?.length, 15000, 'items list');
	await win.ZoteroPane.collectionsView.selectByID('C' + collection.id);
	await until(() => win.ZoteroPane.itemsView.collectionTreeRows.some(r => r.id === 'C' + collection.id));
	await win.ZoteroPane.itemsView.waitForLoad();
	await sleep(300);
};

// Open a real menu, list what it shows and, given a label, choose that command.
// where: 'items', 'collections', or a menubar popup's ID such as 'menu_ToolsPopup'.
// The library tab must be selected, and the window focused.
const menu = async (where, label) => {
	let id = { items: 'zotero-itemmenu', collections: 'zotero-collectionmenu' }[where] || where;
	let popup = D.getElementById(id);
	let event = { preventDefault() {}, target: P.itemsView.domEl };
	if (where === 'items') await P.onItemsContextMenuOpen(event, 300, 300);
	else if (where === 'collections') await P.onCollectionsContextMenuOpen(event, 100, 200);
	else popup.openPopup(null, '', 50, 50);
	await sleep(1000); // the end of the menu, where plugins' commands go, is filled in late
	let shown = [...popup.querySelectorAll('menuitem')].filter(x => !x.hidden);
	let hit = label && shown.find(x => x.label === label);
	if (hit) hit.doCommand();
	await sleep(100);
	popup.hidePopup();
	return { labels: shown.map(x => x.label), chosen: !!hit };
};
