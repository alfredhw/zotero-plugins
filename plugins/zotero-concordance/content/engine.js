/* Zotero Concordance — search engine.
 *
 * Pure functions, no Zotero and no DOM: the page uses them in Zotero, and the
 * tests in tests/ run them in Node.
 *
 * A corpus is a list of documents { title, authorShort, year, text, ... }.
 * Text may contain "\f" lines marking PDF page breaks (see zotero-text-layer.js).
 */
(function (root) {
	'use strict';

	const WORD = '[\\p{L}\\p{N}]';
	const TOKEN_RE = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;

	const STOPWORDS = new Set((
		'a about above after again against all also although am among an and another any are as at be because been before being below ' +
		'between both but by can could did do does doing done down during each either even ever every few for from further had has have ' +
		'having he her here hers herself him himself his how however i if in into is it its itself just least less like made make many ' +
		'may me might more most much must my myself neither no nor not now of off often on once one only or other others our ours ' +
		'ourselves out over own per perhaps rather same see seen she should since so some such than that the their theirs them ' +
		'themselves then there these they this those though through thus to too toward towards two under until up upon us use used ' +
		'using very was we were what when where whether which while who whom whose why will with within without would yet you your ' +
		'yours yourself yourselves also et al eg ie cf pp vol ibid op cit new first second three four five six seven eight nine ten ' +
		'p s n de la le les des du der die das und von'
	).split(/\s+/));

	function escapeRegex(s) {
		return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	}

	// ------------------------------------------------------------------
	// Corpus
	// ------------------------------------------------------------------

	/**
	 * Add page offsets, word counts and labels to the documents, and put them
	 * in date order (undated last), so "document order" means "by date".
	 */
	function prepareCorpus(docs) {
		const yearOf = (d) => {
			const y = Number.isFinite(d.year) ? d.year : (d.pubDate ? parseInt(d.pubDate, 10) : NaN);
			return Number.isFinite(y) ? y : Infinity;
		};
		const ordered = docs.map((d, i) => ({ d, i, y: yearOf(d), date: String(d.pubDate || '') }))
			.sort((a, b) => a.y - b.y || (a.date < b.date ? -1 : a.date > b.date ? 1 : a.i - b.i))
			.map((x) => x.d);
		const out = ordered.map((d, i) => {
			const text = String(d.text || '');
			const pageStarts = [];
			for (let p = text.indexOf('\f'); p !== -1; p = text.indexOf('\f', p + 1)) pageStarts.push(p);
			const words = (text.match(TOKEN_RE) || []).length;
			const year = Number.isFinite(d.year) ? d.year : (d.pubDate ? parseInt(d.pubDate, 10) : null);
			return Object.assign({}, d, {
				index: i,
				text,
				pageStarts,
				// Only trust page numbers when the text has page breaks in it.
				hasPages: pageStarts.length > 0,
				words,
				year: Number.isFinite(year) ? year : null,
				label: docLabel(d, year)
			});
		});
		const totalWords = out.reduce((n, d) => n + d.words, 0);
		const years = out.map((d) => d.year).filter((y) => y !== null);
		return {
			docs: out,
			totalWords,
			minYear: years.length ? Math.min(...years) : null,
			maxYear: years.length ? Math.max(...years) : null,
			undatedDocs: out.filter((d) => d.year === null).length
		};
	}

	function docLabel(d, year) {
		const who = d.authorShort || (d.authors && d.authors[0] ? String(d.authors[0]).split(',')[0] : '');
		const when = Number.isFinite(year) ? String(year) : 'n.d.';
		return (who ? who + ' ' : '') + when;
	}

	/** 0-based PDF page index of a character offset, or null for documents without pages. */
	function pageOf(doc, offset) {
		if (!doc.hasPages) return null;
		const starts = doc.pageStarts;
		let lo = 0, hi = starts.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (starts[mid] < offset) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	}

	// ------------------------------------------------------------------
	// Queries
	// ------------------------------------------------------------------

	/**
	 * Parse the search box. Commas separate queries (each gets its own line
	 * on the chart). Within a query:
	 *   river          the word, any case
	 *   river*         words starting with "river"
	 *   flood plain    the phrase (across line breaks)
	 *   /rive[rn]s?/   a regular expression
	 */
	function parseQueries(input, { caseSensitive = false } = {}) {
		const flags = caseSensitive ? 'gu' : 'giu';
		const parts = splitQueries(String(input || ''));
		const out = [];
		for (const raw of parts) {
			const q = raw.trim();
			if (!q) continue;
			let source;
			let isPattern = false;
			const rx = q.match(/^\/(.+)\/$/);
			if (rx) {
				source = rx[1];
				isPattern = true;
			}
			else {
				const terms = q.replace(/^["“”]|["“”]$/g, '').split(/\s+/).filter(Boolean);
				if (!terms.length) continue;
				source = terms.map((t) => {
					if (t.includes('*')) isPattern = true;
					return t.split('*').map(escapeRegex).join("[\\p{L}\\p{N}'’\\-]*");
				}).join('[\\s\\f]+');
				source = '(?<!' + WORD + ')' + source + '(?!' + WORD + ')';
			}
			let regex;
			try {
				regex = new RegExp(source, flags);
				if (regex.test('')) throw new Error('matches empty text');
			}
			catch (e) {
				out.push({ label: q, error: 'Not a usable pattern: ' + e.message });
				continue;
			}
			out.push({ label: q, regex, isPattern });
		}
		return out;
	}

	function splitQueries(s) {
		// Commas inside /regex/ are part of the pattern.
		const out = [];
		let cur = '';
		let inRegex = false;
		for (let i = 0; i < s.length; i++) {
			const c = s[i];
			if (c === '/' && (inRegex || cur.trim() === '')) inRegex = !inRegex;
			if (c === ',' && !inRegex) {
				out.push(cur);
				cur = '';
			}
			else cur += c;
		}
		out.push(cur);
		return out;
	}

	// ------------------------------------------------------------------
	// Search
	// ------------------------------------------------------------------

	/**
	 * Find every match of every query.
	 * Returns { hits, queries, perDoc, forms, errors } where
	 *   hits:   [{ id, q, doc, start, end, match, page }] in corpus order,
	 *   perDoc: per query, an array of hit counts per document,
	 *   forms:  per query, a Map of lower-cased matched form -> count.
	 */
	function search(corpus, input, opts = {}) {
		const queries = parseQueries(input, opts);
		const errors = queries.filter((q) => q.error);
		const usable = queries.filter((q) => !q.error);
		const hits = [];
		const perDoc = usable.map(() => new Array(corpus.docs.length).fill(0));
		const forms = usable.map(() => new Map());
		usable.forEach((q, qi) => {
			for (const doc of corpus.docs) {
				q.regex.lastIndex = 0;
				let m;
				while ((m = q.regex.exec(doc.text)) !== null) {
					if (m[0].length === 0) {
						q.regex.lastIndex++;
						continue;
					}
					const match = m[0].replace(/[\s\f]+/g, ' ');
					hits.push({ q: qi, doc: doc.index, start: m.index, end: m.index + m[0].length, match, page: pageOf(doc, m.index) });
					perDoc[qi][doc.index]++;
					const form = opts.caseSensitive ? match : match.toLowerCase();
					forms[qi].set(form, (forms[qi].get(form) || 0) + 1);
				}
			}
		});
		hits.sort((a, b) => a.doc - b.doc || a.start - b.start || a.q - b.q);
		hits.forEach((h, i) => { h.id = i; });
		return { hits, queries: usable, perDoc, forms, errors };
	}

	// ------------------------------------------------------------------
	// Keyword in context
	// ------------------------------------------------------------------

	function flatten(s) {
		return s.replace(/[\s\f]+/g, ' ');
	}

	/** Left context, match, right context: about `width` characters each side, cut at word edges. */
	function kwic(doc, hit, width = 60) {
		const text = doc.text;
		let left = flatten(text.slice(Math.max(0, hit.start - width - 20), hit.start));
		let right = flatten(text.slice(hit.end, hit.end + width + 20));
		if (left.length > width) {
			left = left.slice(left.length - width);
			const sp = left.indexOf(' ');
			if (sp > -1 && sp < 15) left = left.slice(sp + 1);
		}
		if (right.length > width) {
			right = right.slice(0, width);
			const sp = right.lastIndexOf(' ');
			if (sp > width - 15) right = right.slice(0, sp);
		}
		return { left, match: flatten(text.slice(hit.start, hit.end)), right };
	}

	function tokensAround(doc, hit, side, n = 3) {
		if (side === 'left') {
			const before = doc.text.slice(Math.max(0, hit.start - 200), hit.start);
			const toks = before.match(TOKEN_RE) || [];
			return toks.slice(-n).reverse().map((t) => t.toLowerCase());
		}
		const after = doc.text.slice(hit.end, hit.end + 200);
		return (after.match(TOKEN_RE) || []).slice(0, n).map((t) => t.toLowerCase());
	}

	/**
	 * Sort hits:
	 *   'doc'   corpus order (documents as given, then position)
	 *   'left'  by the word before the match, then the one before that…
	 *   'right' by the word after the match…
	 *   'match' by the matched form
	 */
	function sortHits(corpus, hits, by) {
		const arr = hits.slice();
		if (by === 'left' || by === 'right') {
			const keyed = arr.map((h) => ({ h, k: tokensAround(corpus.docs[h.doc], h, by).join('\u0001') }));
			keyed.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.h.id - b.h.id));
			return keyed.map((x) => x.h);
		}
		if (by === 'match') {
			return arr.sort((a, b) => {
				const ka = a.match.toLowerCase(), kb = b.match.toLowerCase();
				return ka < kb ? -1 : ka > kb ? 1 : a.id - b.id;
			});
		}
		return arr.sort((a, b) => a.id - b.id);
	}

	// ------------------------------------------------------------------
	// Over time
	// ------------------------------------------------------------------

	const BUCKET_SIZES = [1, 2, 5, 10, 25, 50, 100, 250];

	function autoBucketSize(corpus, maxBuckets = 40) {
		if (corpus.minYear === null) return 1;
		const span = corpus.maxYear - corpus.minYear + 1;
		for (const s of BUCKET_SIZES) if (span / s <= maxBuckets) return s;
		return BUCKET_SIZES[BUCKET_SIZES.length - 1];
	}

	/**
	 * Group results by publication year.
	 *   size:    years per bucket, or 'auto'
	 *   measure: 'per10k' (hits per 10,000 words), 'count' (hits), 'docs' (% of documents with a hit)
	 * Returns { size, measure, buckets: [{ start, end, label, words, docs }],
	 *           series: [{ label, values: [number|null], hits: [n] }], undated: [{ hits, docs }] }
	 */
	function overTime(corpus, result, { size = 'auto', measure = 'per10k' } = {}) {
		const bucketSize = size === 'auto' ? autoBucketSize(corpus) : Math.max(1, parseInt(size, 10) || 1);
		const buckets = [];
		if (corpus.minYear !== null) {
			const first = Math.floor(corpus.minYear / bucketSize) * bucketSize;
			for (let start = first; start <= corpus.maxYear; start += bucketSize) {
				const end = start + bucketSize - 1;
				buckets.push({
					start, end,
					label: bucketSize === 1 ? String(start) : start + '–' + end,
					words: 0, docs: 0
				});
			}
		}
		const bucketOf = (doc) => (doc.year === null ? -1 : Math.floor((doc.year - buckets[0].start) / bucketSize));
		for (const doc of corpus.docs) {
			const b = bucketOf(doc);
			if (b >= 0) {
				buckets[b].words += doc.words;
				buckets[b].docs++;
			}
		}
		const series = [];
		const undated = [];
		result.queries.forEach((q, qi) => {
			const hits = new Array(buckets.length).fill(0);
			const docsWith = new Array(buckets.length).fill(0);
			let undHits = 0, undDocs = 0;
			corpus.docs.forEach((doc) => {
				const n = result.perDoc[qi][doc.index];
				const b = bucketOf(doc);
				if (b < 0) {
					undHits += n;
					if (n) undDocs++;
					return;
				}
				hits[b] += n;
				if (n) docsWith[b]++;
			});
			const values = buckets.map((bk, i) => {
				if (!bk.docs) return null;
				if (measure === 'count') return hits[i];
				if (measure === 'docs') return 100 * docsWith[i] / bk.docs;
				return bk.words ? 10000 * hits[i] / bk.words : 0;
			});
			series.push({ label: q.label, values, hits, docsWith });
			undated.push({ hits: undHits, docs: undDocs });
		});
		return { size: bucketSize, measure, buckets, series, undated };
	}

	// ------------------------------------------------------------------
	// Overview
	// ------------------------------------------------------------------

	/** Most frequent words outside a stopword list, with how many documents use each. */
	function topWords(corpus, n = 40) {
		const counts = new Map();
		const docFreq = new Map();
		for (const doc of corpus.docs) {
			const seen = new Set();
			const toks = doc.text.match(TOKEN_RE) || [];
			for (const t of toks) {
				const w = t.toLowerCase();
				if (w.length < 3 || STOPWORDS.has(w) || /^[\d'’\-]+$/.test(w)) continue;
				counts.set(w, (counts.get(w) || 0) + 1);
				if (!seen.has(w)) {
					seen.add(w);
					docFreq.set(w, (docFreq.get(w) || 0) + 1);
				}
			}
		}
		const minDocs = corpus.docs.length >= 5 ? 2 : 1;
		return [...counts.entries()]
			.filter(([w]) => docFreq.get(w) >= minDocs)
			.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
			.slice(0, n)
			.map(([word, count]) => ({ word, count, docs: docFreq.get(word) }));
	}

	// ------------------------------------------------------------------
	// Export
	// ------------------------------------------------------------------

	function csvCell(v) {
		const s = v === null || v === undefined ? '' : String(v);
		return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
	}

	function toCSV(corpus, result, hits, width = 60) {
		const header = ['query', 'left', 'match', 'right', 'title', 'authors', 'year', 'pdf_page', 'zotero_item', 'open_at_page'];
		const lines = [header.join(',')];
		for (const h of hits) {
			const doc = corpus.docs[h.doc];
			const k = kwic(doc, h, width);
			const pageNo = h.page === null ? '' : h.page + 1;
			const open = doc.openUri ? doc.openUri + (h.page === null ? '' : '?page=' + (h.page + 1)) : '';
			lines.push([
				result.queries[h.q].label, k.left, k.match, k.right, doc.title,
				(doc.authors || []).join('; '), doc.year === null ? '' : doc.year,
				pageNo, doc.zoteroUri || '', open
			].map(csvCell).join(','));
		}
		return lines.join('\r\n') + '\r\n';
	}

	const api = {
		TOKEN_RE, STOPWORDS,
		prepareCorpus, pageOf, parseQueries, search, kwic, sortHits,
		autoBucketSize, overTime, topWords, toCSV
	};
	if (typeof module !== 'undefined' && module.exports) module.exports = api;
	else root.ConcordanceEngine = api;
})(this);
