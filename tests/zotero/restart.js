// After quitting with plugin tabs open and starting again.
const checks = [];
const check = async (name, f) => {
	try { checks.push({ name, ok: !!(await f()), detail: '' }); }
	catch (e) { checks.push({ name, ok: false, detail: String(e) }); }
};
const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
const mine = (await AddonManager.getAddonsByTypes(['extension'])).filter(a => !/harness/.test(a.id));
await until(() => P.itemsView?.collectionTreeRows?.length, 20000, 'the library');
await sleep(2000);
await check('Restart: Zotero opens normally, with the dock and without leftover tabs', () =>
	T._tabs.length === 1 && D.querySelectorAll('.zotero-timeline-dock').length === 1);
await check('Turning the plugins off leaves nothing behind', async () => {
	for (let a of mine) await a.disable();
	await sleep(1500);
	return mine.length === 4 && !D.querySelector('.zotero-timeline-dock, #dcf-stylesheet, .zotero-custom-menu-item')
		&& ![...D.querySelectorAll('link[rel=localization]')].some(l => /timeline|concordance|voyant|finder/.test(l.getAttribute('href')));
});
await check('Turning them on again works', async () => {
	for (let a of mine) await a.enable();
	await until(() => Zotero.ZoteroTimeline && Zotero.ZoteroConcordance && Zotero.ZoteroToVoyant && Zotero.DataCodeFinder, 10000);
	return until(() => D.querySelector('.zotero-timeline-dock'), 10000);
});
return checks;
