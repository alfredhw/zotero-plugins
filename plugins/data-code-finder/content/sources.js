/* Data & Code Finder — registry lookups
 *
 * Each function makes one or two requests and returns plain objects.
 * Network errors are thrown; the caller records them in "Looked in".
 */

var DataCodeSources = (function () {
    "use strict";

    const UA_NOTE = "DataCodeFinder (Zotero plugin)";

    // DataCite resourceTypeGeneral → our type
    const DATACITE_TYPE = {
        Dataset: "data", Collection: "data", DataPaper: "data", Image: "data",
        Software: "code", ComputationalNotebook: "code", Workflow: "code", Model: "code",
    };
    const DATACITE_TYPE_FILTER =
        "types.resourceTypeGeneral:(Dataset OR Collection OR Software OR ComputationalNotebook OR Workflow OR Model)";

    // Crossref relations that describe the paper's own publication history, not data/code
    const CROSSREF_SKIP_RELATIONS = new Set([
        "has-preprint", "is-preprint-of", "has-review", "is-review-of", "has-version", "is-version-of",
        "is-identical-to", "has-translation", "is-translation-of", "has-reply", "is-reply-to",
        "has-comment", "is-comment-on", "has-manifestation", "is-manifestation-of", "has-expression",
        "is-expression-of", "has-format", "is-format-of", "is-part-of", "has-part", "is-same-as",
        "has-related-material-by", "documents", "is-documented-by", "has-manuscript", "is-manuscript-of",
    ]);

    async function getJSON(url, { timeout = 20000, headers = {} } = {}) {
        const xhr = await Zotero.HTTP.request("GET", url, {
            responseType: "json",
            headers: Object.assign({ Accept: "application/json" }, headers),
            timeout,
            successCodes: false,
        });
        if (xhr.status >= 200 && xhr.status < 300) return xhr.response;
        if (xhr.status === 404) return null;
        let host = url;
        try { host = new URL(url).host; } catch (e) {}
        const err = new Error(`${host} answered ${xhr.status}`);
        err.status = xhr.status;
        throw err;
    }

    // ---------- DataCite ----------

    function parseDataCite(rec) {
        const a = rec.attributes || {};
        const rtg = a.types?.resourceTypeGeneral || "";
        return {
            doi: (a.doi || rec.id || "").toLowerCase(),
            title: a.titles?.[0]?.title || "",
            creators: (a.creators || []).map((c) => {
                let family = c.familyName || "", given = c.givenName || "";
                const personal = c.nameType ? c.nameType === "Personal" : !!(family || given || /,/.test(c.name || ""));
                if (personal && !family && /,/.test(c.name || "")) {
                    [family, given] = c.name.split(/,\s*/, 2);
                }
                return { name: c.name || "", given, family, personal };
            }),
            year: a.publicationYear ? String(a.publicationYear) : "",
            publisher: typeof a.publisher === "string" ? a.publisher : (a.publisher?.name || ""),
            resourceTypeGeneral: rtg,
            resourceType: a.types?.resourceType || rtg,
            type: DATACITE_TYPE[rtg] || "other",
            url: a.url || (a.doi ? `https://doi.org/${a.doi}` : ""),
            relatedIdentifiers: a.relatedIdentifiers || [],
        };
    }

    /** Data/code records in DataCite that point at this DOI. */
    async function dataciteRelatedTo(doi) {
        const d = doi.replace(/"/g, "");
        const q = `relatedIdentifiers.relatedIdentifier:("${d}" OR "https://doi.org/${d}" OR "doi:${d}") AND ${DATACITE_TYPE_FILTER}`;
        const url = `https://api.datacite.org/dois?query=${encodeURIComponent(q)}&page[size]=50`
            + `&fields[dois]=doi,titles,creators,publicationYear,publisher,types,url,relatedIdentifiers`;
        const json = await getJSON(url, { headers: { Accept: "application/vnd.api+json" } });
        const own = d.toLowerCase();
        return (json?.data || []).map(parseDataCite).map((r) => {
            const rels = r.relatedIdentifiers
                .filter((ri) => (ri.relatedIdentifier || "").toLowerCase().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:)/, "") === own)
                .map((ri) => ri.relationType)
                .filter(Boolean);
            r.relations = [...new Set(rels)];
            return r;
        });
    }

    /** Metadata (and type) for a batch of DOIs. Returns Map doi→record. Unknown DOIs are absent. */
    async function dataciteLookup(dois) {
        const out = new Map();
        const list = [...new Set(dois.map((d) => d.toLowerCase()))].filter((d) => !d.includes(","));
        const chunks = [];
        for (let i = 0; i < list.length; i += 25) chunks.push(list.slice(i, i + 25));
        const results = await Promise.all(chunks.map((chunk) => {
            const url = `https://api.datacite.org/dois?ids=${chunk.map(encodeURIComponent).join(",")}`
                + `&page[size]=${chunk.length}`
                + `&fields[dois]=doi,titles,creators,publicationYear,publisher,types,url`;
            return getJSON(url, { headers: { Accept: "application/vnd.api+json" } });
        }));
        for (const json of results) {
            for (const rec of json?.data || []) {
                const r = parseDataCite(rec);
                out.set(r.doi, r);
            }
        }
        return out;
    }

    /** Title search for "possible matches" (opt-in, low confidence). */
    async function dataciteTitleSearch(title, year) {
        const words = (title || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/)
            .filter((w) => w.length > 3 && !STOP.has(w)).slice(0, 7);
        if (words.length < 2) return [];
        const y = parseInt(year);
        // Require all keywords; if that finds nothing, loosen to the first three.
        for (const set of [words.slice(0, 5), words.slice(0, 3)]) {
            let q = `titles.title:(${set.join(" AND ")}) AND ${DATACITE_TYPE_FILTER}`;
            if (y) q += ` AND publicationYear:[${y - 3} TO ${y + 3}]`;
            const url = `https://api.datacite.org/dois?query=${encodeURIComponent(q)}&page[size]=40`
                + `&fields[dois]=doi,titles,creators,publicationYear,publisher,types,url`;
            const json = await getJSON(url, { headers: { Accept: "application/vnd.api+json" } });
            const recs = (json?.data || []).map(parseDataCite);
            if (recs.length) return recs;
        }
        return [];
    }

    const STOP = new Set(["with", "from", "using", "based", "study", "analysis", "data", "dataset", "their",
        "these", "this", "that", "into", "under", "over", "between", "among", "toward", "towards", "through",
        "about", "after", "before", "during", "within", "without", "versus", "case", "effects", "effect",
        "evidence", "approach", "new", "research"]);

    // ---------- Crossref ----------

    /** Relations and dataset-looking references from the paper's Crossref record. */
    async function crossrefWork(doi, mailto) {
        let url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
        if (mailto) url += `?mailto=${encodeURIComponent(mailto)}`;
        const json = await getJSON(url);
        const msg = json?.message;
        if (!msg) return null;
        const relations = [];
        for (const [rel, targets] of Object.entries(msg.relation || {})) {
            if (CROSSREF_SKIP_RELATIONS.has(rel)) continue;
            for (const t of targets || []) {
                const idType = (t["id-type"] || "").toLowerCase();
                if (idType === "doi") relations.push({ relation: rel, doi: String(t.id).toLowerCase() });
                else if (idType === "uri" || idType === "url") relations.push({ relation: rel, url: String(t.id) });
            }
        }
        const refDOIs = (msg.reference || []).map((r) => r.DOI).filter(Boolean).map((d) => d.toLowerCase());
        const preprints = [...(msg.relation?.["has-preprint"] || []), ...(msg.relation?.["is-preprint-of"] || [])]
            .map((t) => String(t.id).toLowerCase());
        return { relations, refDOIs, preprints, refCount: (msg.reference || []).length };
    }

    // ---------- ScholeXplorer (OpenAIRE Scholix hub) ----------

    async function scholix(doi, targetType) {
        const url = `https://api.scholexplorer.openaire.eu/v3/Links?sourcePid=${encodeURIComponent(doi)}`
            + `&targetType=${targetType}`;
        const json = await getJSON(url, { timeout: 25000 });
        const out = [];
        for (const link of json?.result || []) {
            const rel = link.RelationshipType || {};
            const sub = (rel.SubType || "").toLowerCase();
            if (sub.includes("similar")) continue; // "hasamongtopnsimilardocuments" etc.
            const t = link.target || {};
            const ids = t.Identifier || [];
            const doiID = ids.find((i) => (i.IDScheme || "").toLowerCase() === "doi");
            const urlID = ids.find((i) => /^https?:/i.test(i.IDURL || "") && !/openaire/i.test(i.IDURL))
                || ids.find((i) => (i.IDScheme || "").toLowerCase() === "url");
            if (!doiID && !urlID) continue;
            out.push({
                doi: doiID ? String(doiID.ID).toLowerCase() : null,
                url: doiID ? `https://doi.org/${doiID.ID}` : (urlID.IDURL || urlID.ID),
                title: t.Title || "",
                type: targetType === "software" ? "code" : "data",
                creators: (t.Creator || []).map((c) => ({ name: c.name || "", personal: true })),
                publisher: (t.Publisher || []).map((p) => p.name).filter(Boolean).join(", "),
                year: (t.PublicationDate || "").slice(0, 4),
                relation: rel.SubType || rel.Name || "related",
            });
        }
        return out;
    }

    // ---------- Hugging Face (arXiv papers only) ----------

    async function huggingFacePaper(arxivID) {
        const json = await getJSON(`https://huggingface.co/api/papers/${encodeURIComponent(arxivID)}`);
        if (!json) return null;
        return {
            url: `https://huggingface.co/papers/${arxivID}`,
            models: json.numTotalModels || 0,
            datasets: json.numTotalDatasets || 0,
            spaces: json.numTotalSpaces || 0,
            githubRepo: json.githubRepo || null,
        };
    }

    // ---------- GitHub (used when adding a repo to Zotero) ----------

    async function githubRepo(ownerRepo) {
        return getJSON(`https://api.github.com/repos/${ownerRepo}`, {
            headers: { Accept: "application/vnd.github+json" },
        });
    }

    return {
        getJSON, dataciteRelatedTo, dataciteLookup, dataciteTitleSearch, crossrefWork, scholix,
        huggingFacePaper, githubRepo, DATACITE_TYPE, UA_NOTE,
    };
})();

if (typeof module !== "undefined") module.exports = DataCodeSources;
