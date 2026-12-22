// Run with: node tests/test-engine.js
const assert = require('assert');
const E = require('../content/engine.js');

let passed = 0;
function test(name, fn) {
	try { fn(); passed++; console.log('ok   ' + name); }
	catch (e) { console.log('FAIL ' + name + '\n     ' + (e.stack || e.message)); process.exitCode = 1; }
}
process.on('exit', () => console.log(`\n${passed} passed`));

const docs = [
	{ title: 'Mills', authorShort: 'Jones', year: 1998, attachmentType: 'application/pdf',
		text: 'The mill stood by the river.\n\f\nRivers carry silt. The river-bank eroded.\n\f\nA flood\nplain formed by the River.' },
	{ title: 'Rivers', authorShort: 'Smith', pubDate: '2019-05-01', attachmentType: 'application/pdf',
		text: 'Riverine systems and rivers. Flood plain ecology. The riverboat sank.' },
	{ title: 'Notes', authors: ['Doe, Jan'], year: null, attachmentType: 'text/plain',
		text: 'Rivers in notes. Undated river notes, a flood plain.' },
	{ title: 'Later', authorShort: 'Ng', year: 2021, attachmentType: 'application/pdf',
		text: 'Nothing about water here at all, only words words words.' }
];
const corpus = E.prepareCorpus(docs);

test('prepareCorpus: years, labels, words, pages', () => {
	// documents come back in date order, undated last
	assert.deepStrictEqual(corpus.docs.map((d) => d.year), [1998, 2019, 2021, null]);
	assert.deepStrictEqual(corpus.docs.map((d) => d.label), ['Jones 1998', 'Smith 2019', 'Ng 2021', 'Doe n.d.']);
	assert.strictEqual(corpus.docs[0].pageStarts.length, 2);
	assert.strictEqual(corpus.docs[0].words, 19, 'river-bank counts as one word');
	assert.strictEqual(corpus.minYear, 1998);
	assert.strictEqual(corpus.undatedDocs, 1);
});

test('word search is case-insensitive and whole-word', () => {
	const r = E.search(corpus, 'river');
	assert.deepStrictEqual(r.hits.map((h) => h.match), ['river', 'river', 'River', 'river']);
	// "river-bank" counts: the hyphen is a word edge for search (like most concordancers)
	assert.deepStrictEqual(r.perDoc[0], [3, 0, 0, 1]);
});

test('pages are 0-based PDF page indexes; none for text files', () => {
	const r = E.search(corpus, 'river');
	assert.deepStrictEqual(r.hits.filter((h) => h.doc === 0).map((h) => h.page), [0, 1, 2]);
	assert.strictEqual(r.hits.find((h) => h.doc === 3).page, null);
	assert.strictEqual(E.search(corpus, 'riverine').hits[0].page, null, 'no page breaks, so no page number');
});

test('wildcards and forms', () => {
	const r = E.search(corpus, 'river*');
	const forms = Object.fromEntries(r.forms[0]);
	assert.deepStrictEqual(forms, { river: 3, rivers: 3, 'river-bank': 1, riverine: 1, riverboat: 1 });
});

test('phrases match across line breaks and page breaks', () => {
	const r = E.search(corpus, 'flood plain');
	assert.strictEqual(r.hits.length, 3);
	assert.strictEqual(r.hits[0].match, 'flood plain');
	assert.strictEqual(r.hits[0].page, 2);
});

test('several queries, a regex with a comma, and a bad regex', () => {
	const r = E.search(corpus, 'mill, /rivers?,? /, /(/');
	assert.strictEqual(r.queries.length, 2);
	assert.strictEqual(r.errors.length, 1);
	assert.strictEqual(r.perDoc[0][0], 1);
	assert(r.perDoc[1].reduce((a, b) => a + b) > 0);
});

test('case-sensitive option', () => {
	assert.strictEqual(E.search(corpus, 'River', { caseSensitive: true }).hits.length, 1);
});

test('kwic cuts at word edges and flattens breaks', () => {
	const r = E.search(corpus, 'plain');
	const k = E.kwic(corpus.docs[0], r.hits[0], 12);
	assert.strictEqual(k.match, 'plain');
	assert(!/[\n\f]/.test(k.left + k.right));
	assert(k.left.endsWith('A flood '), JSON.stringify(k));
});

test('sorting by left and right word', () => {
	const r = E.search(corpus, 'river');
	const left = E.sortHits(corpus, r.hits, 'left').map((h) => E.kwic(corpus.docs[h.doc], h, 20).left.trim().split(' ').pop().toLowerCase());
	assert.deepStrictEqual(left, ['the', 'the', 'the', 'undated']);
	// right-sort keys: "" (end of text) < "bank eroded" < "notes a" < "rivers carry"
	const right = E.sortHits(corpus, r.hits, 'right').map((h) => h.doc + ':' + h.page);
	assert.deepStrictEqual(right, ['0:2', '0:1', '3:null', '0:0']);
});

test('over time: per 10k words, counts, % documents, undated', () => {
	const r = E.search(corpus, 'river');
	const t = E.overTime(corpus, r, { size: 1, measure: 'count' });
	assert.strictEqual(t.buckets.length, 2021 - 1998 + 1);
	assert.strictEqual(t.series[0].values[0], 3);
	assert.strictEqual(t.series[0].values[1], null, 'years with no documents are gaps');
	assert.strictEqual(t.series[0].values[2019 - 1998], 0);
	assert.deepStrictEqual(t.undated[0], { hits: 1, docs: 1 });
	const p = E.overTime(corpus, r, { size: 1, measure: 'per10k' });
	assert(Math.abs(p.series[0].values[0] - 10000 * 3 / 19) < 1e-9);
	const d = E.overTime(corpus, r, { size: 10, measure: 'docs' });
	assert.deepStrictEqual(d.buckets.map((b) => b.label), ['1990–1999', '2000–2009', '2010–2019', '2020–2029']);
	assert.deepStrictEqual(d.series[0].values, [100, null, 0, 0]);
});

test('auto bucket size', () => {
	assert.strictEqual(E.autoBucketSize({ minYear: 1990, maxYear: 2024 }), 1);
	assert.strictEqual(E.autoBucketSize({ minYear: 1900, maxYear: 2024 }), 5);
	assert.strictEqual(E.autoBucketSize({ minYear: 1100, maxYear: 2024 }), 25);
});

test('top words skip stopwords and numbers', () => {
	const tw = E.topWords(corpus, 5).map((w) => w.word);
	assert(tw.includes('river'), tw);
	assert(!tw.includes('the') && !tw.includes('and'));
});

test('CSV export quotes fields and builds open-at-page links', () => {
	const c = E.prepareCorpus([{ title: 'A "quoted", title', year: 2000, attachmentType: 'application/pdf',
		openUri: 'zotero://open-pdf/library/items/ABCD1234', zoteroUri: 'zotero://select/library/items/PARENT01',
		text: 'one\n\f\ntwo river, three' }]);
	const r = E.search(c, 'river');
	const csv = E.toCSV(c, r, r.hits);
	assert(csv.includes('"A ""quoted"", title"'));
	assert(csv.includes('zotero://open-pdf/library/items/ABCD1234?page=2'));
	assert.strictEqual(csv.split('\r\n').length, 3);
});

test('speed: 20 documents x 300k characters', () => {
	const big = 'The river flows past the old mill and the flood plain beyond it. '.repeat(4600);
	const c = E.prepareCorpus(Array.from({ length: 20 }, (_, i) => ({ title: 'D' + i, year: 1980 + i, text: big })));
	const t0 = Date.now();
	const r = E.search(c, 'river*, flood plain, mill');
	E.overTime(c, r);
	E.sortHits(c, r.hits.slice(0, 5000), 'left');
	const ms = Date.now() - t0;
	console.log('     ' + r.hits.length + ' hits in ' + ms + ' ms');
	assert(ms < 4000);
});
