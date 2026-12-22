// Made-up corpus for the test harness: 120 "articles", 1958–2024, whose vocabulary
// drifts over time (punch cards fade, computers rise, then the internet, then AI).
window.makeTestCorpus = function () {
	let seed = 7;
	const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
	const pick = (a) => a[Math.floor(rnd() * a.length)];
	const base = ['the office', 'clerical work', 'skilled labor', 'management', 'the firm', 'productivity', 'wages', 'training',
		'the bank', 'routine tasks', 'supervisors', 'the department', 'job design', 'organization', 'workers', 'skills'];
	const verbs = ['reshaped', 'replaced', 'complemented', 'reorganized', 'deskilled', 'expanded', 'changed', 'automated'];
	const eras = [
		{ until: 1975, words: ['punch cards', 'tabulating machines', 'mainframe', 'keypunch operators', 'data processing'] },
		{ until: 1995, words: ['computers', 'personal computers', 'word processing', 'spreadsheets', 'computerization'] },
		{ until: 2012, words: ['the internet', 'computers', 'email', 'information technology', 'networked computers'] },
		{ until: 2100, words: ['artificial intelligence', 'machine learning', 'algorithms', 'computers', 'platforms', 'AI'] },
	];
	const surnames = ['Autor', 'Levy', 'Murnane', 'Braverman', 'Zuboff', 'Attewell', 'Hirschhorn', 'Spenner', 'Bresnahan', 'Acemoglu', 'Frey', 'Osborne'];
	const docs = [];
	for (let i = 0; i < 120; i++) {
		const year = 1958 + Math.floor(rnd() * 67);
		const era = eras.find((e) => year <= e.until);
		const pages = 6 + Math.floor(rnd() * 14);
		const pageTexts = [];
		for (let p = 0; p < pages; p++) {
			const sentences = [];
			for (let s = 0; s < 18; s++) {
				const tech = rnd() < 0.55 ? pick(era.words) : pick(eras[Math.floor(rnd() * eras.length)].words.slice(0, 2));
				sentences.push(`In ${pick(base)}, ${tech} ${pick(verbs)} ${pick(base)} and ${pick(base)}.`);
				if (rnd() < 0.05) sentences.push('The river of paperwork never slowed.');
			}
			pageTexts.push(sentences.join(' '));
		}
		const a = pick(surnames);
		docs.push({
			title: `${pick(['Technology', 'Work', 'Skill', 'Automation', 'Clerks'])} and ${pick(['the Office', 'Labor', 'Management', 'the Firm'])}: Study ${i + 1}`,
			authors: [`${a}, A.`],
			authorShort: a,
			year: i % 23 === 0 ? null : year,
			pubDate: i % 23 === 0 ? '' : String(year),
			itemID: 1000 + i,
			attachmentID: 5000 + i,
			attachmentType: i % 17 === 0 ? 'text/html' : 'application/pdf',
			zoteroUri: `zotero://select/library/items/ITEM${String(i).padStart(4, '0')}`,
			openUri: `zotero://open-pdf/library/items/ATT${String(i).padStart(5, '0')}`,
			text: pageTexts.join('\n\f\n'),
		});
	}
	return docs;
};
