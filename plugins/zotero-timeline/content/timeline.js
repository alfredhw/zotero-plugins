/* Zotero Timeline — timeline page.
 *
 * Runs in two settings:
 *  - inside Zotero (a tab or the dock under the items list), where the plugin
 *    calls ZTimeline.attach(host) with a bridge object for talking to Zotero;
 *  - as an exported standalone page, where window.ZT_STATIC carries a frozen
 *    copy of the data and library actions are hidden.
 */
(function () {
	'use strict';

	const $ = (id) => document.getElementById(id);
	const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
	const YEAR_MS = 365.2425 * 24 * 3600 * 1000;
	const DAY_MS = 24 * 3600 * 1000;
	const SOURCE_NAMES = { published: 'a published', original: 'an original', added: 'a date-added' };

	let host = null;
	let isStatic = false;
	let mode = 'tab';
	let timeline = null;
	let dataset = null;

	const state = {
		payload: { items: [], source: { kind: 'follow', label: '' } },
		prefs: { displayMode: 'author-title', colorMode: 'author', dateSource: 'published' },
		search: '',
		tags: new Set(),
		libSel: new Set(),
		detailsId: null,
		ctxId: null,
		visible: [],      // placed items currently shown, sorted by time
		undated: [],      // items with no date for the current source (after filters)
		fallbackCount: 0,
		byId: new Map(),
		firstRender: true,
	};

	// ------------------------------------------------------------------
	// Helpers
	// ------------------------------------------------------------------

	function esc(s) {
		return String(s == null ? '' : s)
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;');
	}

	function hash(str) {
		let h = 2166136261;
		for (let i = 0; i < str.length; i++) {
			h ^= str.charCodeAt(i);
			h = Math.imul(h, 16777619);
		}
		return h >>> 0;
	}

	function hueFor(str) {
		return Math.round((hash(str) * 137.508) % 360);
	}

	function tagColor(tag) {
		return `hsl(${hueFor('tag:' + tag)}, 65%, 48%)`;
	}

	// Years are stored with historical numbering for BCE (375 BC -> -375), so
	// the axis reads 500 BCE, 400 BCE ... 0, 100 rather than 501 BCE, 401 BCE.
	function yearLabel(y) {
		return y < 0 ? `${-y} BCE` : String(y);
	}

	function formatDate(d) {
		if (!d) return '';
		let s = '';
		if (d.precision === 'century') {
			const n = d.century;
			const sfx = (n % 100 >= 11 && n % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
			return `${n}${sfx} century${d.y < 0 ? ' BCE' : ''}`;
		}
		if (d.precision === 'day') s = `${d.d} ${MONTHS[d.m]} ${yearLabel(d.y)}`;
		else if (d.precision === 'month') s = `${MONTHS[d.m]} ${yearLabel(d.y)}`;
		else s = yearLabel(d.y);
		return (d.circa ? 'c. ' : '') + s;
	}

	function placedDate(item) {
		const src = state.prefs.dateSource;
		if (src === 'original') {
			if (item.dates.original) return { date: item.dates.original, fallback: false };
			if (item.dates.published) return { date: item.dates.published, fallback: true };
			return null;
		}
		if (src === 'added') {
			return item.dates.added ? { date: item.dates.added, fallback: false } : null;
		}
		return item.dates.published ? { date: item.dates.published, fallback: false } : null;
	}

	function label(item, maxLen = 60) {
		const placed = placedDate(item);
		let s;
		switch (state.prefs.displayMode) {
			case 'title-author':
				s = item.authorShort ? `${item.title} (${item.authorShort})` : item.title;
				break;
			case 'title':
				s = item.title;
				break;
			case 'author-year':
				s = `${item.authorShort || item.title} ${placed ? yearLabel(placed.date.y) : ''}`.trim();
				break;
			default:
				s = item.authorShort ? `${item.authorShort}, ${item.title}` : item.title;
		}
		return s.length > maxLen ? s.slice(0, maxLen - 1) + '…' : s;
	}

	function colorsFor(item, spanYears, minYear) {
		const cm = state.prefs.colorMode;
		if (cm === 'none') return { bg: 'hsl(212, 70%, 88%)', border: 'hsl(212, 55%, 62%)' };
		let hue;
		if (cm === 'period') {
			const placed = placedDate(item);
			const y = placed ? placed.date.y : 0;
			const bucket = spanYears > 300 ? 100 : 10;
			const first = Math.floor(minYear / bucket);
			const last = Math.floor((minYear + spanYears) / bucket);
			const idx = Math.floor(y / bucket) - first;
			const n = Math.max(1, last - first);
			// Ordinal ramp: older = cool blue, newer = warm orange
			hue = Math.round(215 - (idx / n) * 190);
		}
		else if (cm === 'itemType') {
			hue = hueFor('type:' + item.itemType);
		}
		else {
			hue = hueFor('author:' + (item.authorKey || ''));
			if (!item.authorKey) return { bg: 'hsl(0, 0%, 88%)', border: 'hsl(0, 0%, 65%)' };
		}
		return { bg: `hsl(${hue}, 68%, 84%)`, border: `hsl(${hue}, 50%, 55%)` };
	}

	function matchesFilters(item) {
		if (state.tags.size) {
			if (!item.tags.some(t => state.tags.has(t))) return false;
		}
		if (state.search) {
			const hay = item._hay || (item._hay = [
				item.title, item.creatorsText, item.publication, item.itemTypeName,
				item.dates.published && item.dates.published.raw,
				item.dates.original && item.dates.original.raw,
				item.tags.join(' '),
			].join(' ').toLowerCase());
			for (const word of state.search.split(/\s+/)) {
				if (word && !hay.includes(word)) return false;
			}
		}
		return true;
	}

	// ------------------------------------------------------------------
	// Building the dataset
	// ------------------------------------------------------------------

	function compute() {
		const visible = [];
		const undated = [];
		let fallbackCount = 0;
		for (const item of state.payload.items) {
			if (!matchesFilters(item)) continue;
			const placed = placedDate(item);
			if (!placed) {
				undated.push(item);
				continue;
			}
			if (placed.fallback) fallbackCount++;
			visible.push({ item, placed });
		}
		visible.sort((a, b) => a.placed.date.t - b.placed.date.t);
		state.visible = visible;
		state.undated = undated;
		state.fallbackCount = fallbackCount;
	}

	function classesFor(entry) {
		const cls = [];
		if (entry.placed.date.circa) cls.push('uncertain');
		if (entry.placed.fallback) cls.push('fallback');
		if (state.libSel.has(entry.item.id)) cls.push('lib-selected');
		return cls.join(' ');
	}

	function tooltipFor(entry) {
		const { item, placed } = entry;
		const lines = [`<strong>${esc(item.title)}</strong>`];
		if (item.creatorsText) lines.push(esc(item.creatorsText));
		let dateLine = esc(formatDate(placed.date));
		if (placed.fallback) dateLine += ' <em>(published date; no original date)</em>';
		else if (state.prefs.dateSource === 'original') dateLine += ' <em>(original)</em>';
		lines.push(dateLine);
		const typeLine = [item.itemTypeName, item.publication].filter(Boolean).map(esc).join(' · ');
		if (typeLine) lines.push(`<span style="opacity:.75">${typeLine}</span>`);
		if (item.tags.length) {
			const shown = item.tags.slice(0, 8).map(esc).join(', ');
			lines.push(`<span style="opacity:.75">Tags: ${shown}${item.tags.length > 8 ? '…' : ''}</span>`);
		}
		return lines.join('<br>');
	}

	function datasetRows() {
		const vis = state.visible;
		const years = vis.map(e => e.placed.date.y);
		const minYear = years.length ? years[0] : 0;
		const span = years.length ? Math.max(1, years[years.length - 1] - minYear) : 1;
		return vis.map((entry) => {
			const c = colorsFor(entry.item, span, minYear);
			return {
				id: entry.item.id,
				content: label(entry.item),
				start: new Date(entry.placed.date.t),
				title: tooltipFor(entry),
				className: classesFor(entry),
				style: `background-color:${c.bg};border-color:${c.border};`,
			};
		});
	}

	function bounds() {
		const vis = state.visible;
		if (!vis.length) return null;
		const min = vis[0].placed.date.t;
		const max = vis[vis.length - 1].placed.date.t;
		const span = Math.max(max - min, 2 * YEAR_MS);
		const pad = Math.max(span * 0.35, YEAR_MS);
		// Extra room on the right: labels extend rightward from their date
		const padRight = Math.max(span * 0.8, 2 * YEAR_MS);
		return { min: new Date(min - pad), max: new Date(max + padRight), span: span + pad + padRight };
	}

	// Like timeline.fit(), but leaves room at the right for the last labels
	function fitWithLabels(animate = true) {
		const vis = state.visible;
		if (!vis.length) return;
		const first = vis[0].placed.date.t;
		const last = vis[vis.length - 1].placed.date.t;
		const span = Math.max(last - first, 30 * DAY_MS);
		const width = Math.max(300, $('timeline').clientWidth);
		// Reserve roughly 260px for labels on the right
		const frac = Math.min(0.6, 260 / width);
		const total = span / (1 - frac - 0.03);
		timeline.setWindow(new Date(first - total * 0.03), new Date(first - total * 0.03 + total),
			{ animation: animate ? { duration: 300, easingFunction: 'easeInOutQuad' } : false });
	}

	function render({ fit = false } = {}) {
		compute();
		const rows = datasetRows();
		const b = bounds();
		if (b) {
			timeline.setOptions({
				min: b.min,
				max: b.max,
				zoomMax: Math.max(b.span * 1.05, 10 * YEAR_MS),
			});
		}
		const keep = new Set(rows.map(r => r.id));
		const stale = dataset.getIds().filter(id => !keep.has(id));
		if (stale.length) dataset.remove(stale);
		dataset.update(rows);

		if (state.detailsId != null && !keep.has(state.detailsId)) {
			// Keep details open for undated items; close if the item vanished entirely
			if (!state.byId.has(state.detailsId)) closeDetails();
		}

		if ((fit || state.firstRender) && rows.length) {
			fitWithLabels(false);
			state.firstRender = false;
		}

		renderChrome();
	}

	// ------------------------------------------------------------------
	// Toolbar, filter bar, notices, undated list
	// ------------------------------------------------------------------

	function renderChrome() {
		const src = state.payload.source || {};
		const chip = $('source-chip');
		chip.textContent = src.label || (isStatic ? 'Exported timeline' : '');
		chip.title = src.kind === 'follow'
			? 'Following the library view: changes to the selected collection, search, or tag filter update this timeline'
			: 'Pinned set of items';
		chip.classList.toggle('following', src.kind === 'follow');
		$('follow-btn').hidden = isStatic || src.kind === 'follow' || mode === 'dock';

		const total = state.payload.items.length;
		const placed = state.visible.length;
		$('item-count').textContent = `${placed.toLocaleString()} on timeline`
			+ (state.undated.length ? ` · ${state.undated.length.toLocaleString()} undated` : '');

		// Filter bar
		const filtering = state.search || state.tags.size;
		$('filter-bar').hidden = !filtering;
		if (filtering) {
			const matched = placed + state.undated.length;
			$('filter-text').textContent = `Showing ${matched.toLocaleString()} of ${total.toLocaleString()} items`;
			const chips = $('tag-chips');
			chips.textContent = '';
			for (const tag of state.tags) {
				const el = document.createElement('span');
				el.className = 'tag-chip';
				const dot = document.createElement('span');
				dot.className = 'dot';
				dot.style.background = tagColor(tag);
				const txt = document.createElement('span');
				txt.textContent = tag;
				const x = document.createElement('button');
				x.textContent = '×';
				x.title = 'Remove tag filter';
				x.addEventListener('click', () => toggleTag(tag));
				el.append(dot, txt, x);
				chips.append(el);
			}
		}
		$('tag-btn').textContent = state.tags.size ? `Tags (${state.tags.size})` : 'Tags';

		// Notices
		const notices = [];
		if (state.payload.truncated) {
			const t = state.payload.truncated;
			notices.push(`Showing the first ${t.shown.toLocaleString()} of ${t.total.toLocaleString()} items. Pick a collection or search to narrow the view.`);
		}
		if (state.prefs.dateSource === 'original' && state.fallbackCount) {
			notices.push(`${state.fallbackCount} item(s) have no original date and are shown faded at their published date. Add a line like “original-date: 1274” to an item’s Extra field to place it by original date.`);
		}
		const nb = $('notice-bar');
		nb.hidden = !notices.length;
		nb.textContent = notices.join('  ');

		// Undated
		const und = $('undated');
		und.hidden = !state.undated.length;
		if (state.undated.length) {
			const listOpen = !$('undated-list').hidden;
			$('undated-toggle').textContent = `${listOpen ? '▾' : '▸'} ${state.undated.length} item(s) without ${SOURCE_NAMES[state.prefs.dateSource]} date`;
			const ul = $('undated-list');
			ul.textContent = '';
			for (const item of state.undated.slice(0, 500)) {
				const li = document.createElement('li');
				li.textContent = item.authorShort ? `${item.authorShort}, ${item.title}` : item.title;
				li.addEventListener('click', () => activate(item.id, { fromList: true }));
				li.addEventListener('dblclick', () => host && host.openItems([item.id]));
				ul.append(li);
			}
		}

		// Empty state
		const empty = $('empty-state');
		empty.hidden = placed > 0;
		if (!placed) {
			empty.textContent = total
				? (filtering ? 'No dated items match the current filter.' : `None of these ${total} items has ${SOURCE_NAMES[state.prefs.dateSource]} date.`)
				: (src.kind === 'follow' ? 'The library view is empty. Select a collection or items with dates.' : 'No items.');
		}
	}

	function buildTagList() {
		const counts = new Map();
		for (const item of state.payload.items) {
			for (const t of item.tags) counts.set(t, (counts.get(t) || 0) + 1);
		}
		// Drop selected tags that no longer exist
		for (const t of [...state.tags]) if (!counts.has(t)) state.tags.delete(t);

		const q = $('tag-search').value.trim().toLowerCase();
		const list = $('tag-list');
		list.textContent = '';
		const tags = [...counts.keys()].sort((a, b) => a.localeCompare(b));
		if (!tags.length) {
			list.innerHTML = '<div class="muted" style="padding:6px">No tags on these items</div>';
			return;
		}
		for (const tag of tags) {
			if (q && !tag.toLowerCase().includes(q)) continue;
			const row = document.createElement('label');
			row.className = 'tag-row';
			const cb = document.createElement('input');
			cb.type = 'checkbox';
			cb.checked = state.tags.has(tag);
			cb.addEventListener('change', () => toggleTag(tag));
			const dot = document.createElement('span');
			dot.className = 'dot';
			dot.style.background = tagColor(tag);
			const name = document.createElement('span');
			name.textContent = tag;
			const count = document.createElement('span');
			count.className = 'count';
			count.textContent = counts.get(tag);
			row.append(cb, dot, name, count);
			list.append(row);
		}
	}

	function toggleTag(tag) {
		if (state.tags.has(tag)) state.tags.delete(tag);
		else state.tags.add(tag);
		buildTagList();
		render();
	}

	// ------------------------------------------------------------------
	// Selection, details, context menu
	// ------------------------------------------------------------------

	function activate(id, { fromList = false } = {}) {
		if (mode === 'dock' && host) {
			// Docked under the items list: the item pane already shows details,
			// so selecting on the timeline selects in the library.
			host.selectInLibrary([id]);
			return;
		}
		showDetails(id);
		if (!fromList && timeline) timeline.setSelection([id]);
	}

	function showDetails(id) {
		const item = state.byId.get(id);
		if (!item) return;
		state.detailsId = id;
		const body = $('details-body');
		body.textContent = '';

		const h = document.createElement('h2');
		h.textContent = item.title;
		body.append(h);

		const addMeta = (text) => {
			if (!text) return;
			const p = document.createElement('div');
			p.className = 'meta';
			p.textContent = text;
			body.append(p);
		};
		addMeta(item.creatorsText);
		const d = item.dates;
		if (d.published) addMeta(`Published: ${formatDate(d.published)}` + (d.published.raw && d.published.raw !== formatDate(d.published) ? `  (“${d.published.raw}”)` : ''));
		if (d.original) addMeta(`Original: ${formatDate(d.original)}`);
		if (d.added) addMeta(`Added: ${formatDate(d.added)}`);
		addMeta([item.itemTypeName, item.publication].filter(Boolean).join(' · '));

		if (item.abstract) {
			const a = document.createElement('div');
			a.className = 'abstract';
			a.textContent = item.abstract;
			body.append(a);
		}
		if (item.tags.length) {
			const tags = document.createElement('div');
			tags.className = 'tags';
			for (const t of item.tags) {
				const s = document.createElement('span');
				s.textContent = t;
				tags.append(s);
			}
			body.append(tags);
		}
		if (host && !isStatic) {
			const actions = document.createElement('div');
			actions.className = 'actions';
			const mk = (text, fn) => {
				const b = document.createElement('button');
				b.textContent = text;
				b.addEventListener('click', fn);
				actions.append(b);
			};
			mk('Show in Library', () => host.selectInLibrary([id]));
			mk(item.hasAttachment ? 'Open PDF' : 'Open Link', () => host.openItems([id]));
			mk('Add Tag…', () => host.addTag([id]));
			body.append(actions);
			const note = document.createElement('div');
			note.className = 'note';
			note.textContent = 'Double-click an item to open it. Right-click for more.';
			body.append(note);
		}
		$('details').hidden = false;
		if (timeline) timeline.redraw();
	}

	function closeDetails() {
		state.detailsId = null;
		$('details').hidden = true;
		if (timeline) timeline.redraw();
	}

	function openContextMenu(id, x, y) {
		if (!host || isStatic) return;
		state.ctxId = id;
		const menu = $('ctx-menu');
		const item = state.byId.get(id);
		menu.querySelector('[data-action="open"]').textContent = item && item.hasAttachment ? 'Open PDF' : 'Open Link';
		menu.hidden = false;
		const w = menu.offsetWidth;
		const h = menu.offsetHeight;
		menu.style.left = Math.min(x, window.innerWidth - w - 4) + 'px';
		menu.style.top = Math.min(y, window.innerHeight - h - 4) + 'px';
	}

	function closeMenus() {
		$('ctx-menu').hidden = true;
		document.querySelectorAll('.dropdown.open').forEach(d => d.classList.remove('open'));
	}

	function ctxSelectionIds() {
		// If the right-clicked item is part of a multi-selection, act on all of it
		const sel = timeline ? timeline.getSelection() : [];
		return sel.includes(state.ctxId) ? sel : [state.ctxId];
	}

	function stepSelection(dir) {
		if (!state.visible.length) return;
		const sel = timeline.getSelection();
		let idx = sel.length ? state.visible.findIndex(e => e.item.id === sel[sel.length - 1]) : -1;
		if (idx === -1) {
			// Start from the item nearest the centre of the window
			const w = timeline.getWindow();
			const mid = (w.start.getTime() + w.end.getTime()) / 2;
			idx = state.visible.findIndex(e => e.placed.date.t >= mid);
			if (idx === -1) idx = state.visible.length - 1;
		}
		else {
			idx = Math.min(state.visible.length - 1, Math.max(0, idx + dir));
		}
		const entry = state.visible[idx];
		timeline.setSelection([entry.item.id]);
		ensureVisible(entry.placed.date.t);
		activate(entry.item.id);
	}

	function ensureVisible(t) {
		const w = timeline.getWindow();
		const margin = (w.end - w.start) * 0.08;
		if (t < w.start.getTime() + margin || t > w.end.getTime() - margin) {
			timeline.moveTo(new Date(t), { animation: { duration: 250, easingFunction: 'easeInOutQuad' } });
		}
	}

	// ------------------------------------------------------------------
	// Export
	// ------------------------------------------------------------------

	function buildSVG() {
		const root = $('timeline');
		const rootRect = root.getBoundingClientRect();
		const W = Math.round(rootRect.width);
		const H = Math.round(rootRect.height);
		const cs = getComputedStyle(document.documentElement);
		const bg = cs.getPropertyValue('--bg').trim() || '#ffffff';
		const muted = cs.getPropertyValue('--muted').trim() || '#666';
		const border = cs.getPropertyValue('--border').trim() || '#ccc';
		const rel = (r) => ({ x: r.left - rootRect.left, y: r.top - rootRect.top, w: r.width, h: r.height });
		const inside = (r) => r.x + r.w > 0 && r.x < W && r.y + r.h > 0 && r.y < H;
		const parts = [];
		parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="${bg}"/>`);

		// Grid lines
		root.querySelectorAll('.vis-time-axis .vis-grid:not(.vis-measure)').forEach((el) => {
			const r = rel(el.getBoundingClientRect());
			if (!inside(r)) return;
			const major = el.classList.contains('vis-major');
			parts.push(`<line x1="${r.x.toFixed(1)}" y1="${r.y.toFixed(1)}" x2="${r.x.toFixed(1)}" y2="${(r.y + r.h).toFixed(1)}" stroke="${border}" stroke-width="1" opacity="${major ? 1 : 0.6}"/>`);
		});
		// Axis labels
		root.querySelectorAll('.vis-time-axis .vis-text:not(.vis-measure)').forEach((el) => {
			const r = rel(el.getBoundingClientRect());
			if (!inside(r) || !el.textContent.trim()) return;
			const major = el.classList.contains('vis-major');
			parts.push(`<text x="${(r.x + 3).toFixed(1)}" y="${(r.y + r.h * 0.72).toFixed(1)}" font-size="${major ? 12 : 11}" fill="${muted}" font-weight="${major ? 600 : 400}">${esc(el.textContent.trim())}</text>`);
		});
		// Item stems and dots
		root.querySelectorAll('.vis-item.vis-line, .vis-item.vis-dot').forEach((el) => {
			const r = rel(el.getBoundingClientRect());
			if (!inside(r)) return;
			const s = getComputedStyle(el);
			const color = s.borderLeftColor || s.borderTopColor || border;
			if (el.classList.contains('vis-line')) {
				parts.push(`<line x1="${(r.x + r.w / 2).toFixed(1)}" y1="${r.y.toFixed(1)}" x2="${(r.x + r.w / 2).toFixed(1)}" y2="${(r.y + r.h).toFixed(1)}" stroke="${color}" stroke-width="1"/>`);
			}
			else {
				parts.push(`<circle cx="${(r.x + r.w / 2).toFixed(1)}" cy="${(r.y + r.h / 2).toFixed(1)}" r="${(r.w / 2).toFixed(1)}" fill="${color}"/>`);
			}
		});
		// Item boxes
		let clipN = 0;
		root.querySelectorAll('.vis-item.vis-box').forEach((el) => {
			const r = rel(el.getBoundingClientRect());
			if (!inside(r)) return;
			const s = getComputedStyle(el);
			const dashed = el.classList.contains('uncertain') ? ' stroke-dasharray="4 3"' : '';
			const op = el.classList.contains('fallback') ? ' opacity="0.72"' : '';
			const clipId = `c${clipN++}`;
			parts.push(`<g${op}><clipPath id="${clipId}"><rect x="${r.x.toFixed(1)}" y="${r.y.toFixed(1)}" width="${r.w.toFixed(1)}" height="${r.h.toFixed(1)}"/></clipPath>`
				+ `<rect x="${r.x.toFixed(1)}" y="${r.y.toFixed(1)}" width="${r.w.toFixed(1)}" height="${r.h.toFixed(1)}" rx="4" fill="${s.backgroundColor}" stroke="${s.borderTopColor}"${dashed}/>`);
			let tx = r.x + 7;
			el.querySelectorAll('.zt-label .dot').forEach((dot) => {
				const dr = rel(dot.getBoundingClientRect());
				parts.push(`<circle cx="${(dr.x + dr.w / 2).toFixed(1)}" cy="${(dr.y + dr.h / 2).toFixed(1)}" r="${(dr.w / 2).toFixed(1)}" fill="${getComputedStyle(dot).backgroundColor}"/>`);
				tx = dr.x + dr.w + 4;
			});
			const txt = el.querySelector('.zt-label .txt');
			const text = txt ? txt.textContent : el.textContent;
			parts.push(`<text x="${tx.toFixed(1)}" y="${(r.y + r.h / 2 + 4).toFixed(1)}" font-size="12" fill="${s.color}" clip-path="url(#${clipId})">${esc(text)}</text></g>`);
		});

		return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif">${parts.join('')}</svg>`;
	}

	function svgToPngDataURL(svg, scale = 2) {
		return new Promise((resolve, reject) => {
			const img = new Image();
			img.onload = () => {
				const canvas = document.createElement('canvas');
				canvas.width = img.width * scale;
				canvas.height = img.height * scale;
				const ctx = canvas.getContext('2d');
				ctx.scale(scale, scale);
				ctx.drawImage(img, 0, 0);
				resolve(canvas.toDataURL('image/png'));
			};
			img.onerror = () => reject(new Error('Could not render the image'));
			img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
		});
	}

	function downloadInBrowser(name, href) {
		const a = document.createElement('a');
		a.download = name;
		a.href = href;
		document.body.append(a);
		a.click();
		a.remove();
	}

	async function doExport(kind) {
		closeMenus();
		const base = 'timeline-' + new Date().toISOString().slice(0, 10);
		try {
			if (kind === 'svg') {
				const svg = buildSVG();
				if (host && !isStatic) await host.saveFile({ name: base + '.svg', ext: 'svg', filterTitle: 'SVG Image', text: svg });
				else downloadInBrowser(base + '.svg', 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
			}
			else if (kind === 'png') {
				const url = await svgToPngDataURL(buildSVG());
				if (host && !isStatic) await host.saveFile({ name: base + '.png', ext: 'png', filterTitle: 'PNG Image', dataURL: url });
				else downloadInBrowser(base + '.png', url);
			}
			else if (kind === 'html' && host && !isStatic) {
				const items = state.payload.items.filter(matchesFilters).map((it) => {
					const copy = Object.assign({}, it);
					delete copy._hay;
					return copy;
				});
				const snapshot = {
					payload: { source: { kind: 'pinned', label: state.payload.source.label || 'Exported timeline' }, items },
					prefs: Object.assign({}, state.prefs),
				};
				await host.exportStandalone(JSON.stringify(snapshot), base + '.html');
			}
		}
		catch (e) {
			console.error(e);
			alert('Export failed: ' + e.message);
		}
	}

	// ------------------------------------------------------------------
	// Timeline construction
	// ------------------------------------------------------------------

	function axisFormat(date, scale) {
		const y = date.year();
		switch (scale) {
			case 'millisecond': return date.format('SSS');
			case 'second': return date.format('s');
			case 'minute': return date.format('HH:mm');
			case 'hour': return date.format('HH:mm');
			case 'weekday': return date.format('ddd D');
			case 'day': return date.format('D');
			case 'week': return date.format('w');
			case 'month': return date.format('MMM');
			default: return yearLabel(y);
		}
	}

	function axisMajorFormat(date, scale) {
		const y = yearLabel(date.year());
		switch (scale) {
			case 'millisecond':
			case 'second':
			case 'minute':
			case 'hour':
			case 'weekday':
			case 'day': return `${date.format('MMMM')} ${y}`;
			case 'week':
			case 'month': return y;
			default: return '';
		}
	}

	function buildTimeline() {
		dataset = new vis.DataSet([]);
		const options = {
			width: '100%',
			height: '100%',
			orientation: { axis: 'top', item: 'top' },
			align: 'left',
			stack: true,
			showCurrentTime: false,
			multiselect: true,
			zoomMin: DAY_MS,
			zoomFriction: 6,
			margin: { item: { horizontal: 6, vertical: 4 }, axis: 6 },
			// Content is built as DOM nodes below, and tooltips are escaped by us
			xss: { disabled: true },
			tooltip: { followMouse: true, overflowMethod: 'cap', delay: 250 },
			format: { minorLabels: axisFormat, majorLabels: axisMajorFormat },
			template: (row) => {
				const wrap = document.createElement('div');
				wrap.className = 'zt-label';
				if (row && state.tags.size) {
					const item = state.byId.get(row.id);
					if (item) {
						for (const t of item.tags) {
							if (!state.tags.has(t)) continue;
							const dot = document.createElement('span');
							dot.className = 'dot';
							dot.style.background = tagColor(t);
							dot.title = t;
							wrap.append(dot);
						}
					}
				}
				const txt = document.createElement('span');
				txt.className = 'txt';
				txt.textContent = row ? row.content : '';
				wrap.append(txt);
				return wrap;
			},
		};
		timeline = new vis.Timeline($('timeline'), dataset, options);

		timeline.on('select', (props) => {
			if (!props.event) return; // programmatic
			const ids = props.items;
			if (!ids.length) {
				if (mode !== 'dock') closeDetails();
				return;
			}
			if (mode === 'dock' && host) host.selectInLibrary(ids);
			else showDetails(ids[ids.length - 1]);
		});
		timeline.on('doubleClick', (props) => {
			if (props.item != null && host && !isStatic) host.openItems([props.item]);
		});
		timeline.on('contextmenu', (props) => {
			if (props.item == null) return;
			props.event.preventDefault();
			const sel = timeline.getSelection();
			if (!sel.includes(props.item)) timeline.setSelection([props.item]);
			openContextMenu(props.item, props.event.clientX, props.event.clientY);
		});
	}

	// ------------------------------------------------------------------
	// Wiring
	// ------------------------------------------------------------------

	function setPref(key, value) {
		state.prefs[key] = value;
		if (host && host.setPref) host.setPref(key, value);
	}

	function wireUI() {
		$('search-box').addEventListener('input', (e) => {
			state.search = e.target.value.trim().toLowerCase();
			render();
		});
		for (const [id, key] of [['date-source', 'dateSource'], ['display-mode', 'displayMode'], ['color-mode', 'colorMode']]) {
			$(id).addEventListener('change', (e) => {
				setPref(key, e.target.value);
				render({ fit: key === 'dateSource' });
			});
		}
		$('fit-btn').addEventListener('click', () => fitWithLabels());
		$('clear-filter').addEventListener('click', () => {
			state.search = '';
			$('search-box').value = '';
			state.tags.clear();
			buildTagList();
			render();
		});
		$('follow-btn').addEventListener('click', () => host && host.followLibrary());
		$('dock-btn').addEventListener('click', () => host && host.toggleDock());

		for (const dd of document.querySelectorAll('.dropdown')) {
			dd.querySelector('.dd-btn').addEventListener('click', (e) => {
				e.stopPropagation();
				const wasOpen = dd.classList.contains('open');
				closeMenus();
				if (!wasOpen) {
					dd.classList.add('open');
					if (dd.id === 'tag-dropdown') {
						buildTagList();
						$('tag-search').focus();
					}
				}
			});
			dd.querySelector('.dd-panel').addEventListener('click', e => e.stopPropagation());
		}
		$('tag-search').addEventListener('input', buildTagList);
		document.querySelectorAll('[data-export]').forEach((b) => {
			b.addEventListener('click', () => doExport(b.dataset.export));
		});

		$('details-close').addEventListener('click', () => {
			closeDetails();
			timeline.setSelection([]);
		});
		$('undated-toggle').addEventListener('click', () => {
			$('undated-list').hidden = !$('undated-list').hidden;
			renderChrome();
		});

		$('ctx-menu').addEventListener('click', (e) => {
			const action = e.target.dataset && e.target.dataset.action;
			if (!action || !host) return;
			const ids = ctxSelectionIds();
			closeMenus();
			if (action === 'show') host.selectInLibrary(ids);
			else if (action === 'open') host.openItems(ids);
			else if (action === 'tag') host.addTag(ids);
		});
		document.addEventListener('click', closeMenus);
		window.addEventListener('blur', closeMenus);

		document.addEventListener('keydown', (e) => {
			const inField = e.target.matches && e.target.matches('input, select, textarea');
			if (e.key === 'Escape') {
				if (inField) e.target.blur();
				const menusOpen = !$('ctx-menu').hidden || document.querySelector('.dropdown.open');
				if (menusOpen) closeMenus();
				else if (!$('details').hidden) {
					closeDetails();
					timeline.setSelection([]);
				}
				else if (state.search || state.tags.size) $('clear-filter').click();
				return;
			}
			if (inField || e.metaKey || e.ctrlKey || e.altKey) return;
			if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); stepSelection(1); }
			else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); stepSelection(-1); }
			else if (e.key === 'Enter') {
				const sel = timeline.getSelection();
				if (sel.length && host && !isStatic) host.openItems(sel);
			}
			else if (e.key === 'f' || e.key === 'F') fitWithLabels();
			else if (e.key === '/') { e.preventDefault(); $('search-box').focus(); }
			else if (e.key === '+' || e.key === '=') timeline.zoomIn(0.4);
			else if (e.key === '-') timeline.zoomOut(0.4);
		});
	}

	function applyPrefsToControls() {
		$('date-source').value = state.prefs.dateSource;
		$('display-mode').value = state.prefs.displayMode;
		$('color-mode').value = state.prefs.colorMode;
		$('dock-btn').textContent = mode === 'dock' ? 'Open in Tab' : 'Dock Below Items';
		$('dock-btn').title = mode === 'dock'
			? 'Move the timeline into its own tab'
			: 'Show the timeline under the items list, following your selection';
		document.body.classList.toggle('dock', mode === 'dock');
		document.body.classList.toggle('static', isStatic);
	}

	function ingest(payload) {
		state.payload = payload;
		state.byId = new Map(payload.items.map(i => [i.id, i]));
	}

	async function refresh() {
		if (!host) return;
		const json = await host.getPayload();
		const payload = typeof json === 'string' ? JSON.parse(json) : json;
		const firstLoad = state.firstRender;
		ingest(payload);
		buildTagList();
		render();
		if (state.detailsId != null && state.byId.has(state.detailsId) && !$('details').hidden) {
			showDetails(state.detailsId);
		}
		if (firstLoad && host.getLibrarySelection) {
			setLibrarySelection(host.getLibrarySelection());
		}
	}

	function setLibrarySelection(ids) {
		state.libSel = new Set(ids || []);
		if (!timeline) return;
		const updates = [];
		for (const entry of state.visible) {
			const want = classesFor(entry);
			const cur = dataset.get(entry.item.id);
			if (cur && cur.className !== want) updates.push({ id: entry.item.id, className: want });
		}
		if (updates.length) dataset.update(updates);
		// In the dock, bring a single selected item into view
		if (mode === 'dock' && ids && ids.length === 1) {
			const entry = state.visible.find(e => e.item.id === ids[0]);
			if (entry) ensureVisible(entry.placed.date.t);
		}
	}

	async function attach(h) {
		host = h;
		mode = host.mode || 'tab';
		Object.assign(state.prefs, host.getPrefs ? host.getPrefs() : {});
		applyPrefsToControls();
		await refresh();
	}

	function init() {
		buildTimeline();
		wireUI();
		if (window.ZT_STATIC) {
			isStatic = true;
			mode = 'tab';
			const snap = window.ZT_STATIC;
			Object.assign(state.prefs, snap.prefs || {});
			host = null;
			applyPrefsToControls();
			ingest(snap.payload);
			buildTagList();
			render({ fit: true });
		}
		else {
			applyPrefsToControls();
			renderChrome();
		}
	}

	window.ZTimeline = {
		attach,
		refresh,
		setLibrarySelection,
		// For testing
		_state: state,
		_buildSVG: () => buildSVG(),
		get _timeline() { return timeline; },
	};

	init();
})();
