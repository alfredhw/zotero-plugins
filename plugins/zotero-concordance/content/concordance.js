/* Zotero Concordance — page.
 *
 * Runs in an iframe inside a Zotero tab. The plugin calls
 * ZConcordance.attach(host), where host is a small bridge to Zotero
 * (see makeHost in bootstrap.js). The search itself is done here, with
 * the functions in engine.js.
 */
(function () {
	'use strict';

	const E = window.ConcordanceEngine;
	const $ = (id) => document.getElementById(id);
	const SERIES = 6;
	const PAGE_ROWS = 400;

	let host = null;

	const state = {
		payload: null,
		corpus: null,
		result: null,
		time: null,
		sorted: [],
		shown: PAGE_ROWS,
		filter: { bucket: null, doc: null },
		focusIndex: -1,
		query: '',
		prefs: { measure: 'per10k', bucket: 'auto', width: 60, sort: 'doc', caseSensitive: false },
		loading: false,
	};

	// ------------------------------------------------------------------
	// Helpers
	// ------------------------------------------------------------------

	function el(tag, attrs, ...children) {
		const node = document.createElement(tag);
		if (attrs) {
			for (const [k, v] of Object.entries(attrs)) {
				if (v === null || v === undefined || v === false) continue;
				if (k === 'class') node.className = v;
				else if (k === 'text') node.textContent = v;
				else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
				else node.setAttribute(k, v === true ? '' : v);
			}
		}
		for (const c of children) {
			if (c === null || c === undefined || c === false) continue;
			node.append(c instanceof Node ? c : document.createTextNode(String(c)));
		}
		return node;
	}

	function svgEl(tag, attrs) {
		const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
		for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
		return node;
	}

	const fmtInt = (n) => Number(n).toLocaleString();
	function fmtVal(v, measure) {
		if (v === null || v === undefined) return '–';
		if (measure === 'count') return fmtInt(v);
		if (measure === 'docs') return (v >= 10 ? Math.round(v) : v.toFixed(1)) + '%';
		return v >= 100 ? Math.round(v).toLocaleString() : v >= 10 ? v.toFixed(1) : v.toFixed(2);
	}
	const MEASURE_UNIT = { per10k: 'per 10,000 words', count: 'hits', docs: 'of documents' };

	function setPref(key, value) {
		state.prefs[key] = value;
		if (host && host.setPref) host.setPref(key, value);
	}

	function notice(html) {
		const bar = $('notice-bar');
		bar.textContent = '';
		if (!html) {
			bar.hidden = true;
			return;
		}
		if (html instanceof Node) bar.append(html);
		else bar.textContent = html;
		bar.hidden = false;
	}

	function show(which) {
		for (const id of ['loading', 'overview', 'results', 'empty-state']) $(id).hidden = id !== which;
	}

	// ------------------------------------------------------------------
	// Loading
	// ------------------------------------------------------------------

	async function load() {
		if (state.loading) return;
		state.loading = true;
		show('loading');
		notice(null);
		$('loading-text').textContent = 'Reading text…';
		$('loading-bar').style.width = '0';
		$('loading-detail').textContent = '';
		$('export-btn').disabled = true;

		const poll = setInterval(() => {
			try {
				const p = JSON.parse(host.getProgress());
				if (!p) return;
				if (p.total) {
					$('loading-text').textContent = `Reading text: ${Math.min(p.done + 1, p.total)} of ${p.total}`;
					$('loading-bar').style.width = Math.round(100 * p.done / p.total) + '%';
				}
				$('loading-detail').textContent = p.title || '';
			}
			catch (e) { /* no progress yet */ }
		}, 150);

		try {
			state.payload = JSON.parse(await host.loadCorpus());
		}
		catch (e) {
			clearInterval(poll);
			state.loading = false;
			show('empty-state');
			$('empty-state').textContent = 'Could not read the text: ' + (e && e.message ? e.message : e);
			return;
		}
		clearInterval(poll);
		$('loading-text').textContent = 'Preparing…';
		$('loading-bar').style.width = '100%';
		await new Promise((r) => setTimeout(r, 0));

		state.corpus = E.prepareCorpus(state.payload.docs);
		state.loading = false;
		state.filter = { bucket: null, doc: null };
		renderHeader();

		if (!state.corpus.docs.length) {
			show('empty-state');
			const es = $('empty-state');
			es.textContent = '';
			es.append(
				el('p', { text: state.payload.itemCount
					? 'None of these items has text that can be searched.'
					: 'There are no items here. Select some items or a collection, then open the concordance from the right-click menu.' }),
				skippedBlock()
			);
			return;
		}
		if (state.query) runSearch(state.query);
		else showOverview();
	}

	function renderHeader() {
		const p = state.payload;
		const c = state.corpus;
		$('source-chip').textContent = p.source.label || 'Concordance';
		$('source-chip').title = p.source.label || '';
		const bits = [`${fmtInt(c.docs.length)} document${c.docs.length === 1 ? '' : 's'}`, `${fmtInt(c.totalWords)} words`];
		if (c.minYear !== null) bits.push(c.minYear === c.maxYear ? String(c.minYear) : `${c.minYear}–${c.maxYear}`);
		$('corpus-stats').textContent = bits.join(' · ');

		const warnings = [];
		if (p.truncated) warnings.push(`Only the first ${fmtInt(p.truncated.shown)} of ${fmtInt(p.truncated.total)} items were read (see the maxItems setting).`);
		if (p.skipped && p.skipped.length) warnings.push(`${p.skipped.length} item${p.skipped.length === 1 ? ' has' : 's have'} no searchable text.`);
		if (p.reindexed) warnings.push(`${p.reindexed} item${p.reindexed === 1 ? ' was' : 's were'} indexed in full first.`);
		notice(warnings.length ? warnings.join(' ') : null);
	}

	function skippedBlock() {
		const p = state.payload;
		const box = el('div');
		if (!p.skipped || !p.skipped.length) return box;
		const list = el('ul', { hidden: true }, ...p.skipped.map((s) => el('li', null, el('b', { text: s.title }), ' — ' + s.reason)));
		const btn = el('button', { class: 'link-btn', text: `Show the ${p.skipped.length} item${p.skipped.length === 1 ? '' : 's'} without searchable text` });
		btn.addEventListener('click', () => { list.hidden = !list.hidden; });
		box.append(btn, list);
		return box;
	}

	// ------------------------------------------------------------------
	// Overview (before a search)
	// ------------------------------------------------------------------

	function showOverview() {
		show('overview');
		const c = state.corpus;
		$('overview-count').textContent = `${fmtInt(c.docs.length)} document${c.docs.length === 1 ? '' : 's'}`;
		const box = $('top-words');
		box.textContent = 'Counting…';
		setTimeout(() => {
			const words = E.topWords(c, 60);
			box.textContent = '';
			for (const w of words) {
				box.append(el('button', {
					class: 'word-chip',
					title: `${fmtInt(w.count)} times in ${fmtInt(w.docs)} document${w.docs === 1 ? '' : 's'}`,
					onclick: () => { $('search-box').value = w.word; runSearch(w.word); },
				}, w.word, el('span', { class: 'n', text: fmtInt(w.count) })));
			}
		}, 0);
		const sk = $('skipped');
		sk.textContent = '';
		sk.append(skippedBlock());
		sk.hidden = !(state.payload.skipped && state.payload.skipped.length);
	}

	// ------------------------------------------------------------------
	// Search
	// ------------------------------------------------------------------

	function runSearch(q) {
		state.query = q.trim();
		if (!state.corpus) return;
		if (!state.query) {
			state.result = null;
			$('export-btn').disabled = true;
			showOverview();
			return;
		}
		const result = E.search(state.corpus, state.query, { caseSensitive: state.prefs.caseSensitive });
		if (result.errors.length) {
			notice(result.errors.map((e) => `“${e.label}”: ${e.error}`).join(' · '));
		}
		else renderHeader();
		if (!result.queries.length) return;
		if (result.queries.length > SERIES) {
			notice(`Only the first ${SERIES} searches are shown; separate fewer with commas.`);
			result.queries = result.queries.slice(0, SERIES);
			result.perDoc = result.perDoc.slice(0, SERIES);
			result.forms = result.forms.slice(0, SERIES);
			result.hits = result.hits.filter((h) => h.q < SERIES);
		}
		state.result = result;
		state.filter = { bucket: null, doc: null };
		show('results');
		$('export-btn').disabled = !result.hits.length;
		computeTime();
		renderLegend();
		renderChart();
		renderForms();
		applyFilters();
	}

	function computeTime() {
		state.time = E.overTime(state.corpus, state.result, { size: state.prefs.bucket, measure: state.prefs.measure });
	}

	function applyFilters() {
		const { bucket, doc } = state.filter;
		let hits = state.result.hits;
		if (bucket !== null) {
			const b = state.time.buckets[bucket];
			hits = hits.filter((h) => {
				const y = state.corpus.docs[h.doc].year;
				return y !== null && y >= b.start && y <= b.end;
			});
		}
		if (doc !== null) hits = hits.filter((h) => h.doc === doc);
		state.sorted = E.sortHits(state.corpus, hits, state.prefs.sort);
		state.shown = PAGE_ROWS;
		renderDocs();
		state.focusIndex = -1;
		renderKwic();
		renderFilterChips();
		renderChartSelection();
		renderDocSelection();
	}

	// ------------------------------------------------------------------
	// Chart
	// ------------------------------------------------------------------

	function renderLegend() {
		const lg = $('legend');
		lg.textContent = '';
		state.result.queries.forEach((q, i) => {
			const total = state.result.perDoc[i].reduce((a, b) => a + b, 0);
			lg.append(el('span', { class: 'legend-item' },
				el('span', { class: `swatch s${i}` }),
				el('span', { text: `${q.label} (${fmtInt(total)})` })));
		});
		lg.append(el('span', { class: 'legend-item muted', title: 'How much text the corpus has in each period' },
			el('span', { class: 'swatch bars' }), 'words in corpus'));
	}

	function niceMax(v) {
		if (!(v > 0)) return 1;
		const p = Math.pow(10, Math.floor(Math.log10(v)));
		for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (v <= m * p) return m * p;
		return 10 * p;
	}

	function renderChart() {
		const box = $('chart');
		box.textContent = '';
		const t = state.time;
		const foot = $('chart-foot');
		foot.textContent = '';
		if (!t.buckets.length) {
			box.append(el('div', { class: 'muted', style: 'padding:70px 0;text-align:center', text: 'None of these documents has a date, so there is nothing to plot.' }));
			return;
		}
		const W = Math.max(300, box.clientWidth - 20);
		const H = Math.max(120, box.clientHeight);
		const m = { l: 46, r: 8, t: 10, b: 22 };
		const pw = W - m.l - m.r;
		const ph = H - m.t - m.b;
		const n = t.buckets.length;
		const bw = pw / n;
		const x = (i) => m.l + (i + 0.5) * bw;

		let max = 0;
		for (const s of t.series) for (const v of s.values) if (v !== null && v > max) max = v;
		const top = niceMax(max);
		const y = (v) => m.t + ph - (v / top) * ph;
		const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', id: 'chart-svg' });

		// corpus size bars
		const maxWords = Math.max(1, ...t.buckets.map((b) => b.words));
		const bars = svgEl('g', { class: 'bars' });
		t.buckets.forEach((b, i) => {
			if (!b.words) return;
			const h = (b.words / maxWords) * ph * 0.9;
			bars.append(svgEl('rect', { x: m.l + i * bw + bw * 0.12, y: m.t + ph - h, width: Math.max(1, bw * 0.76), height: h, fill: 'var(--bars)' }));
		});
		svg.append(bars);

		// grid and y axis
		const grid = svgEl('g', { class: 'grid' });
		const axis = svgEl('g', { class: 'axis' });
		for (let k = 0; k <= 4; k++) {
			const v = (top * k) / 4;
			const yy = y(v);
			if (k > 0) grid.append(svgEl('line', { x1: m.l, x2: W - m.r, y1: yy, y2: yy }));
			const label = svgEl('text', { x: m.l - 6, y: yy + 3.5, 'text-anchor': 'end' });
			label.textContent = fmtVal(v, state.prefs.measure);
			axis.append(label);
		}
		axis.append(svgEl('line', { x1: m.l, x2: W - m.r, y1: m.t + ph, y2: m.t + ph }));

		// x labels
		const every = Math.max(1, Math.ceil(n / Math.max(1, pw / 46)));
		t.buckets.forEach((b, i) => {
			if (i % every !== 0) return;
			const label = svgEl('text', { x: x(i), y: H - 6, 'text-anchor': 'middle' });
			label.textContent = String(b.start);
			axis.append(label);
		});
		svg.append(grid, axis);

		// series
		t.series.forEach((s, si) => {
			const color = `var(--s${si})`;
			let d = '';
			let pen = false;
			s.values.forEach((v, i) => {
				if (v === null) {
					pen = false;
					return;
				}
				d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1);
				pen = true;
			});
			svg.append(svgEl('path', { d, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
			const r = n > 60 ? 1.6 : 2.6;
			s.values.forEach((v, i) => {
				if (v === null) return;
				svg.append(svgEl('circle', { cx: x(i), cy: y(v), r, fill: color }));
			});
		});

		// hover / click targets
		const hits = svgEl('g', { id: 'bucket-hits' });
		t.buckets.forEach((b, i) => {
			const rect = svgEl('rect', { class: 'bucket-hit', x: m.l + i * bw, y: m.t, width: bw, height: ph, 'data-i': i });
			rect.addEventListener('mousemove', (ev) => showTip(ev, i));
			rect.addEventListener('mouseleave', hideTip);
			rect.addEventListener('click', () => {
				state.filter.bucket = state.filter.bucket === i ? null : i;
				applyFilters();
			});
			hits.append(rect);
		});
		svg.append(hits);
		box.append(svg);
		renderChartSelection();

		const und = t.undated.map((u, i) => (u.hits ? `${state.result.queries[i].label}: ${fmtInt(u.hits)} in ${u.docs}` : null)).filter(Boolean);
		const parts = [];
		parts.push(t.size === 1 ? 'By year of publication.' : `Grouped in ${t.size}-year periods by year of publication.`);
		parts.push('Click a period to see its lines.');
		if (state.corpus.undatedDocs) {
			parts.push(`${state.corpus.undatedDocs} undated document${state.corpus.undatedDocs === 1 ? '' : 's'} not plotted` + (und.length ? ` (hits there: ${und.join('; ')}).` : '.'));
		}
		foot.textContent = parts.join(' ');
	}

	function renderChartSelection() {
		for (const r of document.querySelectorAll('.bucket-hit')) {
			r.classList.toggle('selected', Number(r.getAttribute('data-i')) === state.filter.bucket);
		}
	}

	function showTip(ev, i) {
		const t = state.time;
		const b = t.buckets[i];
		let tip = $('chart-tip');
		if (!tip) {
			tip = el('div', { id: 'chart-tip' });
			$('chart').append(tip);
		}
		tip.textContent = '';
		tip.append(el('b', { text: b.start === b.end ? String(b.start) : `${b.start}–${b.end}` }));
		if (!b.docs) tip.append(el('div', { class: 'muted', text: 'No documents' }));
		t.series.forEach((s, si) => {
			if (!b.docs) return;
			tip.append(el('div', null,
				el('span', { class: `swatch s${si}`, style: 'margin-right:5px;vertical-align:middle' }),
				`${s.label}: ${fmtVal(s.values[i], t.measure)} ${MEASURE_UNIT[t.measure]}`,
				el('span', { class: 'muted', text: ` · ${fmtInt(s.hits[i])} hit${s.hits[i] === 1 ? '' : 's'} in ${s.docsWith[i]} of ${b.docs} docs` })));
		});
		if (b.docs) tip.append(el('div', { class: 'muted', text: `${fmtInt(b.words)} words in ${b.docs} document${b.docs === 1 ? '' : 's'}` }));
		const box = $('chart').getBoundingClientRect();
		const left = ev.clientX - box.left + 14;
		tip.style.left = Math.min(left, box.width - tip.offsetWidth - 4) + 'px';
		tip.style.top = Math.max(0, ev.clientY - box.top - 10) + 'px';
		tip.hidden = false;
	}

	function hideTip() {
		const tip = $('chart-tip');
		if (tip) tip.hidden = true;
	}

	// ------------------------------------------------------------------
	// Forms, documents, lines
	// ------------------------------------------------------------------

	function renderForms() {
		const box = $('forms');
		box.textContent = '';
		const r = state.result;
		let any = false;
		r.queries.forEach((q, qi) => {
			if (r.forms[qi].size < 2) return;
			any = true;
			box.append(el('span', { class: 'muted', text: q.label + ':' }));
			const forms = [...r.forms[qi].entries()].sort((a, b) => b[1] - a[1]).slice(0, 25);
			for (const [f, c] of forms) {
				box.append(el('span', { class: 'form-chip' }, el('span', { class: `kw s${qi}`, text: f }), el('span', { class: 'n', text: fmtInt(c) })));
			}
		});
		box.hidden = !any;
	}

	function renderDocs() {
		const list = $('docs-list');
		list.textContent = '';
		const r = state.result;
		const bk = state.filter.bucket === null ? null : state.time.buckets[state.filter.bucket];
		const inBucket = (d) => !bk || (d.year !== null && d.year >= bk.start && d.year <= bk.end);
		const rows = state.corpus.docs.filter(inBucket).map((d) => {
			const n = r.perDoc.reduce((sum, arr) => sum + arr[d.index], 0);
			return { d, n, rate: d.words ? (10000 * n) / d.words : 0 };
		}).filter((x) => x.n > 0).sort((a, b) => b.n - a.n || b.rate - a.rate);
		const maxRate = Math.max(1e-9, ...rows.map((x) => x.rate));
		if (!rows.length) list.append(el('div', { class: 'muted', style: 'padding:10px', text: 'No document matches.' }));
		for (const { d, n, rate } of rows) {
			list.append(el('div', {
				class: 'doc-row', 'data-doc': d.index, title: d.title,
				onclick: () => {
					state.filter.doc = state.filter.doc === d.index ? null : d.index;
					applyFilters();
				},
			},
			el('div', { class: 't', text: d.title }),
			el('div', { class: 'm' },
				el('span', { text: d.label }),
				el('span', { text: `${fmtInt(n)} hit${n === 1 ? '' : 's'}` }),
				el('span', { text: `${fmtVal(rate, 'per10k')} per 10k words` })),
			el('div', { class: 'bar', style: `width:${Math.max(2, (100 * rate) / maxRate)}%` })));
		}
	}

	function renderDocSelection() {
		for (const row of document.querySelectorAll('.doc-row')) {
			row.classList.toggle('selected', Number(row.getAttribute('data-doc')) === state.filter.doc);
		}
	}

	function renderFilterChips() {
		const box = $('filter-chips');
		box.textContent = '';
		const add = (label, clear) => {
			box.append(el('span', { class: 'filter-chip' }, label, el('button', { title: 'Remove filter', text: '×', onclick: clear })));
		};
		if (state.filter.bucket !== null) {
			const b = state.time.buckets[state.filter.bucket];
			add(b.start === b.end ? String(b.start) : `${b.start}–${b.end}`, () => { state.filter.bucket = null; applyFilters(); });
		}
		if (state.filter.doc !== null) {
			add(state.corpus.docs[state.filter.doc].label, () => { state.filter.doc = null; applyFilters(); });
		}
		const total = state.result.hits.length;
		const shown = state.sorted.length;
		const docs = new Set(state.sorted.map((h) => h.doc)).size;
		$('kwic-summary').textContent = shown === total
			? `${fmtInt(total)} line${total === 1 ? '' : 's'} in ${fmtInt(docs)} document${docs === 1 ? '' : 's'}`
			: `${fmtInt(shown)} of ${fmtInt(total)} lines, in ${fmtInt(docs)} document${docs === 1 ? '' : 's'}`;
	}

	function renderKwic() {
		const list = $('kwic-list');
		list.textContent = '';
		list.scrollTop = 0;
		appendRows(0, Math.min(state.shown, state.sorted.length));
		updateMore();
	}

	function appendRows(from, to) {
		const list = $('kwic-list');
		const frag = document.createDocumentFragment();
		const width = Number(state.prefs.width) || 60;
		for (let i = from; i < to; i++) {
			const h = state.sorted[i];
			const doc = state.corpus.docs[h.doc];
			const k = E.kwic(doc, h, width);
			const where = h.page === null ? '' : `p. ${h.page + 1}`;
			frag.append(el('div', {
				class: 'kwic-row', 'data-i': i,
				title: `${doc.title}${where ? ' — PDF ' + where : ''}\nClick to open${where ? ' at this page' : ''}. ⌘/Ctrl-click to show the item in your library.`,
			},
			el('span', { class: 'src', text: doc.label }),
			el('span', { class: 'left' }, el('span', { text: k.left })),
			el('span', { class: `kw s${h.q}`, text: k.match }),
			el('span', { class: 'right', text: k.right }),
			el('span', { class: 'pg', text: where })));
		}
		list.append(frag);
	}

	function updateMore() {
		const btn = $('more-btn');
		const rest = state.sorted.length - Math.min(state.shown, state.sorted.length);
		btn.hidden = rest <= 0;
		btn.textContent = `Show ${fmtInt(Math.min(PAGE_ROWS, rest))} more (${fmtInt(rest)} not shown)`;
	}

	function openRow(i, inLibrary) {
		const h = state.sorted[i];
		if (!h || !host) return;
		const doc = state.corpus.docs[h.doc];
		if (inLibrary) host.selectItem(doc.itemID);
		else host.openAt(doc.attachmentID, h.page === null ? -1 : h.page);
	}

	function focusRow(i) {
		const rows = $('kwic-list').querySelectorAll('.kwic-row');
		if (!rows.length) return;
		i = Math.max(0, Math.min(i, rows.length - 1));
		for (const r of rows) r.classList.remove('focus');
		rows[i].classList.add('focus');
		rows[i].scrollIntoView({ block: 'nearest' });
		state.focusIndex = i;
	}

	// ------------------------------------------------------------------
	// Export
	// ------------------------------------------------------------------

	function slug(s) {
		return String(s).normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'search';
	}

	async function exportCSV() {
		if (!state.result) return;
		const csv = E.toCSV(state.corpus, state.result, state.sorted, Number(state.prefs.width) || 60);
		await saveText(`concordance-${slug(state.query)}.csv`, 'csv', 'CSV', csv);
	}

	async function exportSVG() {
		const svg = $('chart-svg');
		if (!svg) return;
		const clone = svg.cloneNode(true);
		clone.querySelector('#bucket-hits').remove();
		// Resolve the CSS variables, so the file looks right outside Zotero
		const cs = getComputedStyle(document.documentElement);
		const resolve = (v) => v.replace(/var\((--[\w-]+)\)/g, (_, name) => cs.getPropertyValue(name).trim() || '#888');
		for (const node of clone.querySelectorAll('[fill],[stroke]')) {
			for (const a of ['fill', 'stroke']) if (node.getAttribute(a)) node.setAttribute(a, resolve(node.getAttribute(a)));
		}
		for (const t of clone.querySelectorAll('text')) {
			t.setAttribute('fill', cs.getPropertyValue('--muted').trim());
			t.setAttribute('font-family', 'Helvetica, Arial, sans-serif');
			t.setAttribute('font-size', '10.5');
		}
		for (const l of clone.querySelectorAll('.grid line, .axis line')) l.setAttribute('stroke', cs.getPropertyValue('--border').trim());
		const vb = clone.getAttribute('viewBox').split(' ');
		clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
		clone.setAttribute('width', vb[2]);
		clone.setAttribute('height', vb[3]);
		clone.removeAttribute('preserveAspectRatio');
		// legend
		const lg = svgEl('g', {});
		state.result.queries.forEach((q, i) => {
			const yy = 14 + i * 14;
			lg.append(svgEl('rect', { x: Number(vb[2]) - 160, y: yy - 6, width: 12, height: 3, fill: cs.getPropertyValue(`--s${i}`).trim() }));
			const t = svgEl('text', { x: Number(vb[2]) - 144, y: yy, 'font-size': '11', 'font-family': 'Helvetica, Arial, sans-serif', fill: cs.getPropertyValue('--fg').trim() });
			t.textContent = q.label;
			lg.append(t);
		});
		clone.append(lg);
		const text = '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone);
		await saveText(`concordance-${slug(state.query)}.svg`, 'svg', 'SVG Image', text);
	}

	async function saveText(name, ext, filterTitle, text) {
		if (host && host.saveFile) {
			await host.saveFile({ name, ext, filterTitle, text });
			return;
		}
		const a = el('a', { href: URL.createObjectURL(new Blob([text])), download: name });
		document.body.append(a);
		a.click();
		a.remove();
	}

	// ------------------------------------------------------------------
	// Wiring
	// ------------------------------------------------------------------

	function bind() {
		$('search-form').addEventListener('submit', (e) => {
			e.preventDefault();
			runSearch($('search-box').value);
		});
		$('search-box').addEventListener('search', () => {
			if (!$('search-box').value) runSearch('');
		});

		for (const dd of document.querySelectorAll('.dropdown')) {
			dd.querySelector('.dd-btn').addEventListener('click', (e) => {
				e.stopPropagation();
				const open = dd.classList.contains('open');
				for (const o of document.querySelectorAll('.dropdown.open')) o.classList.remove('open');
				if (!open) dd.classList.add('open');
			});
			dd.querySelector('.dd-panel').addEventListener('click', (e) => e.stopPropagation());
		}
		document.addEventListener('click', () => {
			for (const o of document.querySelectorAll('.dropdown.open')) o.classList.remove('open');
		});

		$('opt-case').addEventListener('change', (e) => {
			setPref('caseSensitive', e.target.checked);
			if (state.query) runSearch(state.query);
		});
		$('opt-width').addEventListener('change', (e) => {
			setPref('width', Number(e.target.value));
			if (state.result) renderKwic();
		});
		$('measure').addEventListener('change', (e) => {
			setPref('measure', e.target.value);
			computeTime();
			renderChart();
		});
		$('bucket').addEventListener('change', (e) => {
			setPref('bucket', e.target.value);
			state.filter.bucket = null;
			computeTime();
			renderChart();
			applyFilters();
		});
		$('sort').addEventListener('change', (e) => {
			setPref('sort', e.target.value);
			applyFilters();
		});
		for (const b of document.querySelectorAll('[data-export]')) {
			b.addEventListener('click', () => {
				$('export-dropdown').classList.remove('open');
				if (b.dataset.export === 'csv') exportCSV();
				else exportSVG();
			});
		}

		$('kwic-list').addEventListener('click', (e) => {
			const row = e.target.closest('.kwic-row');
			if (!row) return;
			const i = Number(row.getAttribute('data-i'));
			focusRow(i);
			openRow(i, e.metaKey || e.ctrlKey);
		});
		$('kwic-list').addEventListener('keydown', (e) => {
			if (e.key === 'ArrowDown') { focusRow(state.focusIndex + 1); e.preventDefault(); }
			else if (e.key === 'ArrowUp') { focusRow(state.focusIndex - 1); e.preventDefault(); }
			else if (e.key === 'Enter' && state.focusIndex >= 0) openRow(state.focusIndex, e.metaKey || e.ctrlKey);
		});
		$('more-btn').addEventListener('click', () => {
			const from = Math.min(state.shown, state.sorted.length);
			state.shown += PAGE_ROWS;
			appendRows(from, Math.min(state.shown, state.sorted.length));
			updateMore();
		});

		$('reload-btn').addEventListener('click', () => load());
		$('reload-btn').addEventListener('mouseenter', () => {
			$('reload-btn').title = reloadTip();
		});
		$('retarget-btn').addEventListener('mouseenter', () => {
			$('retarget-btn').title = retargetTip();
		});
		$('retarget-btn').addEventListener('click', async () => {
			if (host && host.useLibraryView) {
				await host.useLibraryView();
				load();
			}
		});

		document.addEventListener('keydown', (e) => {
			if (e.key === '/' && document.activeElement !== $('search-box')) {
				e.preventDefault();
				$('search-box').focus();
				$('search-box').select();
			}
			else if (e.key === 'Escape') {
				hideTip();
				for (const o of document.querySelectorAll('.dropdown.open')) o.classList.remove('open');
			}
		});

		let resizeTimer = null;
		new ResizeObserver(() => {
			clearTimeout(resizeTimer);
			resizeTimer = setTimeout(() => { if (state.result && !$('results').hidden) renderChart(); }, 120);
		}).observe($('chart'));
	}

	// Tooltips that say what each button will read, worked out when hovered
	function plural(n, word) {
		return `${fmtInt(n)} ${word}${n === 1 ? '' : 's'}`;
	}

	function reloadTip() {
		let s = null;
		try { s = host && host.describeSource ? JSON.parse(host.describeSource()) : null; }
		catch (e) { /* fall through */ }
		if (!s) return 'Read the same items again';
		if (s.kind === 'collections') {
			return `Read “${s.label}” again, including any items added to it since.`;
		}
		const fixed = s.kind === 'view'
			? `The list was fixed when it was read from the library (“${s.label}”); new items won’t be added. To pick them up, use “Switch to items in library”.`
			: 'These are the items you selected; new items won’t be added.';
		return `Read the same ${plural(s.count, 'item')} again, picking up new OCR, indexing and cleaning settings. ${fixed}`;
	}

	function retargetTip() {
		let v = null;
		try { v = host && host.describeLibraryView ? JSON.parse(host.describeLibraryView()) : null; }
		catch (e) { /* fall through */ }
		if (!v) return 'Read the items now shown in the library instead';
		if (!v.count) return `The library is showing “${v.label}”, which has no items to read.`;
		return `Read the ${plural(v.count, 'item')} now shown in the library (“${v.label}”) instead. Your search is kept.`;
	}

	function applyPrefsToControls() {
		$('opt-case').checked = !!state.prefs.caseSensitive;
		$('opt-width').value = String(state.prefs.width);
		$('measure').value = state.prefs.measure;
		$('bucket').value = String(state.prefs.bucket);
		$('sort').value = state.prefs.sort;
	}

	let bound = false;

	async function attach(h) {
		host = h;
		Object.assign(state.prefs, host.getPrefs ? host.getPrefs() : {});
		if (!bound) {
			bind();
			bound = true;
		}
		applyPrefsToControls();
		if (host.initialQuery) {
			state.query = host.initialQuery;
			$('search-box').value = host.initialQuery;
		}
		await load();
	}

	/** Called by the plugin when the tab is pointed at different items. */
	async function reload(query) {
		if (query !== undefined) {
			state.query = query || '';
			$('search-box').value = state.query;
		}
		await load();
	}

	window.ZConcordance = { attach, reload, _state: state };
})();
