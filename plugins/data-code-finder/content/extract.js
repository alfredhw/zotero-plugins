/* Data & Code Finder — text mining
 *
 * Pure functions (no Zotero calls) so they can be unit-tested outside Zotero.
 * Given a block of text (abstract, extracted PDF text, a note…), find links
 * to datasets and code, and say *where* in the text each one appeared:
 *
 *   statement  – inside a Data/Code Availability (or similar) statement
 *   references – inside the reference list
 *   body       – anywhere else
 */

var DataCodeExtract = (function () {
    "use strict";

    // Headings that introduce an availability-type statement.
    const STATEMENT_RE = new RegExp(
        [
            "(?:data|code|software|materials?|research\\s+data)(?:\\s*(?:,|and|&)\\s*(?:code|software|materials?|data))*\\s+(?:availability|accessibility|access|sharing|archiving|deposition)(?:\\s+statement)?",
            "availability\\s+of\\s+(?:data|code|software|materials|supporting\\s+data)",
            "accession\\s+(?:codes?|numbers?)",
            "open\\s+(?:data|research|practices)(?:\\s+statement)?",
            "(?:code|software)\\s+and\\s+data\\s+availability",
            "supporting\\s+information\\s+available",
        ].join("|"),
        "gi"
    );
    const STATEMENT_SPAN = 1500; // characters after a heading treated as the statement

    const REFS_RE = /(?:^|\n)\s*(?:references(?:\s+cited)?|bibliography|literature\s+cited|works\s+cited)\s*(?:\n|$)/gi;

    const GITHUB_RESERVED = new Set([
        "features", "topics", "orgs", "sponsors", "marketplace", "about", "settings", "login",
        "collections", "apps", "pricing", "site", "security", "enterprise", "explore", "trending",
        "notifications", "issues", "pulls", "search", "github", "readme", "join", "events", "customer-stories",
    ]);
    const HF_RESERVED = new Set([
        "papers", "docs", "blog", "learn", "join", "login", "settings", "pricing", "collections",
        "organizations", "tasks", "spaces", "datasets", "models", "posts", "chat", "enterprise", "api",
    ]);

    // Host patterns. Each returns a hit (or null) from a regex match.
    const HOSTS = [
        {
            re: /(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_.-]{1,100})/gi,
            make(m) {
                const owner = m[1];
                let repo = m[2].replace(/\.git$/i, "").replace(/[._-]+$/, "");
                if (!repo || GITHUB_RESERVED.has(owner.toLowerCase())) return null;
                return { type: "code", host: "GitHub", subtype: "Repository",
                    url: `https://github.com/${owner}/${repo}`, label: `${owner}/${repo}` };
            },
        },
        {
            re: /(?:https?:\/\/)?(?:www\.)?gitlab\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/gi,
            make(m) {
                const repo = m[2].replace(/\.git$/i, "").replace(/[._-]+$/, "");
                if (!repo || ["users", "explore", "help", "-"].includes(m[1])) return null;
                return { type: "code", host: "GitLab", subtype: "Repository",
                    url: `https://gitlab.com/${m[1]}/${repo}`, label: `${m[1]}/${repo}` };
            },
        },
        {
            re: /(?:https?:\/\/)?(?:www\.)?(bitbucket\.org|codeberg\.org)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/gi,
            make(m) {
                const repo = m[3].replace(/\.git$/i, "").replace(/[._-]+$/, "");
                if (!repo) return null;
                const host = m[1].toLowerCase().startsWith("bitbucket") ? "Bitbucket" : "Codeberg";
                return { type: "code", host, subtype: "Repository",
                    url: `https://${m[1].toLowerCase()}/${m[2]}/${repo}`, label: `${m[2]}/${repo}` };
            },
        },
        {
            re: /(?:https?:\/\/)?(?:www\.)?huggingface\.co\/(datasets\/|spaces\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/gi,
            make(m) {
                const kind = (m[1] || "").toLowerCase();
                const owner = m[2], name = m[3].replace(/[._-]+$/, "");
                if (!kind && HF_RESERVED.has(owner.toLowerCase())) return null;
                if (!name) return null;
                if (kind === "datasets/") {
                    return { type: "data", host: "Hugging Face", subtype: "Dataset",
                        url: `https://huggingface.co/datasets/${owner}/${name}`, label: `${owner}/${name}` };
                }
                if (kind === "spaces/") {
                    return { type: "code", host: "Hugging Face", subtype: "Space",
                        url: `https://huggingface.co/spaces/${owner}/${name}`, label: `${owner}/${name}` };
                }
                return { type: "code", host: "Hugging Face", subtype: "Model",
                    url: `https://huggingface.co/${owner}/${name}`, label: `${owner}/${name}` };
            },
        },
        {
            re: /(?:https?:\/\/)?(?:www\.)?codeocean\.com\/capsule\/(\d+)/gi,
            make: (m) => ({ type: "code", host: "Code Ocean", subtype: "Capsule",
                url: `https://codeocean.com/capsule/${m[1]}`, label: `Capsule ${m[1]}` }),
        },
        {
            re: /swh:1:(?:dir|rev|rel|snp|cnt):[0-9a-f]{40}/gi,
            make: (m) => ({ type: "code", host: "Software Heritage", subtype: "Archived code",
                url: `https://archive.softwareheritage.org/${m[0]}`, label: m[0].slice(0, 22) + "…" }),
        },
        {
            // Zenodo record URLs → Zenodo DOI (DataCite tells us whether it is data or software)
            re: /(?:https?:\/\/)?(?:www\.)?zenodo\.org\/(?:records?|deposit|uploads)\/(\d+)/gi,
            make: (m) => ({ doi: `10.5281/zenodo.${m[1]}`, host: "Zenodo",
                url: `https://zenodo.org/records/${m[1]}`, label: `Zenodo ${m[1]}` }),
        },
        {
            re: /(?:https?:\/\/)?datadryad\.org\/(?:stash\/dataset\/|dataset\/)doi:(10\.5061\/[A-Za-z0-9._\-\/]+)/gi,
            make: (m) => ({ doi: m[1], host: "Dryad", url: `https://doi.org/${m[1]}`, label: m[1] }),
        },
        {
            re: /persistentId=doi:(10\.\d{4,9}\/[A-Za-z0-9._\-\/]+)/gi,
            make: (m) => ({ doi: m[1], host: "Dataverse", url: `https://doi.org/${m[1]}`, label: m[1] }),
        },
        {
            re: /(?:https?:\/\/)?(?:www\.)?osf\.io\/([a-z0-9]{5})(?![a-z0-9])/gi,
            make(m) {
                const id = m[1].toLowerCase();
                if (["preprints", "registries", "institutions", "meetings", "search"].includes(id)) return null;
                return { type: "data", host: "OSF", subtype: "Project",
                    url: `https://osf.io/${id}/`, label: `OSF ${id}` };
            },
        },
        {
            re: /(?:https?:\/\/)?(?:[a-z0-9-]+\.)?figshare\.com\/(?:articles|collections|s)\/[^\s<>"')\]]+/gi,
            make: (m) => ({ type: "data", host: "figshare", subtype: "Item",
                url: cleanURL(m[0].startsWith("http") ? m[0] : "https://" + m[0]), label: "figshare item" }),
        },
        {
            re: /(?:https?:\/\/)?(?:www\.)?kaggle\.com\/datasets\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)/gi,
            make: (m) => ({ type: "data", host: "Kaggle", subtype: "Dataset",
                url: `https://www.kaggle.com/datasets/${m[1]}/${m[2]}`, label: `${m[1]}/${m[2]}` }),
        },
        {
            re: /(?:https?:\/\/)?(?:www\.)?openneuro\.org\/datasets\/(ds\d{6})/gi,
            make: (m) => ({ type: "data", host: "OpenNeuro", subtype: "Dataset",
                url: `https://openneuro.org/datasets/${m[1]}`, label: m[1] }),
        },
        {
            re: /(?:https?:\/\/)?data\.mendeley\.com\/datasets\/([a-z0-9]{10})/gi,
            make: (m) => ({ type: "data", host: "Mendeley Data", subtype: "Dataset",
                url: `https://data.mendeley.com/datasets/${m[1]}`, label: m[1] }),
        },
        {
            re: /(?:https?:\/\/)?physionet\.org\/content\/([a-z0-9-]+)/gi,
            make: (m) => ({ type: "data", host: "PhysioNet", subtype: "Dataset",
                url: `https://physionet.org/content/${m[1]}/`, label: m[1] }),
        },
        {
            re: /(?:https?:\/\/)?(?:www\.)?icpsr\.umich\.edu\/[^\s<>"']*?studies\/(\d{3,6})/gi,
            make: (m) => ({ type: "data", host: "ICPSR", subtype: "Study",
                url: `https://www.icpsr.umich.edu/web/ICPSR/studies/${m[1]}`, label: `ICPSR ${m[1]}` }),
        },
    ];

    // Accession numbers (biology). Specific enough to trust anywhere in the text.
    const ACCESSIONS = [
        { re: /\b(GSE\d{3,8})\b/g, host: "NCBI GEO", url: (id) => `https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=${id}` },
        { re: /\b(PRJNA\d{3,9})\b/g, host: "NCBI BioProject", url: (id) => `https://www.ncbi.nlm.nih.gov/bioproject/${id}` },
        { re: /\b(PRJ(?:EB|DB)\d{3,9})\b/g, host: "ENA", url: (id) => `https://www.ebi.ac.uk/ena/browser/view/${id}` },
        { re: /\b(E-(?:MTAB|GEOD)-\d{2,7})\b/g, host: "ArrayExpress", url: (id) => `https://www.ebi.ac.uk/biostudies/arrayexpress/studies/${id}` },
        { re: /\b(EMPIAR-\d{5})\b/g, host: "EMPIAR", url: (id) => `https://www.ebi.ac.uk/empiar/${id}/` },
    ];

    const DOI_RE = /\b(10\.\d{4,9}\/[^\s"'<>]+)/g;

    function cleanURL(u) {
        return u.replace(/[.,;:)\]}>'"]+$/, "");
    }

    function cleanDOI(raw) {
        let d = raw.trim();
        // strip trailing punctuation, but keep balanced parentheses (some DOIs contain them)
        for (;;) {
            const before = d;
            d = d.replace(/[.,;:'"\]}>]+$/, "");
            if (d.endsWith(")") && (d.match(/\(/g) || []).length < (d.match(/\)/g) || []).length) {
                d = d.slice(0, -1);
            }
            if (d === before) break;
        }
        return d.toLowerCase();
    }

    /** Normalise extracted PDF text so links broken across lines survive. */
    function normalise(text) {
        if (!text) return "";
        return text
            .replace(/[­​‌‍﻿]/g, "") // soft hyphen, zero-width chars
            .replace(/\r\n?/g, "\n")
            // a link broken after "/", "-", "_" or "=" continues on the next line
            .replace(/([\/\-_=])[ \t]*\n[ \t]*(?=[A-Za-z0-9])/g, "$1")
            // "https: //" and "doi. org" style spacing artefacts
            .replace(/(https?:)\s+\/\//gi, "$1//")
            .replace(/\bdoi\.\s+org\b/gi, "doi.org");
    }

    function findStatementRegions(text) {
        const regions = [];
        STATEMENT_RE.lastIndex = 0;
        let m;
        while ((m = STATEMENT_RE.exec(text))) {
            regions.push([m.index, m.index + m[0].length + STATEMENT_SPAN, m[0]]);
        }
        return regions;
    }

    function findReferencesStart(text) {
        REFS_RE.lastIndex = 0;
        let m, last = -1;
        while ((m = REFS_RE.exec(text))) {
            // only accept headings in the back half of the document
            if (m.index > text.length * 0.4) last = m.index;
        }
        return last;
    }

    function snippetAround(text, start, end) {
        const a = Math.max(0, start - 110);
        const b = Math.min(text.length, end + 110);
        let s = text.slice(a, b).replace(/\s+/g, " ").trim();
        if (a > 0) s = "…" + s;
        if (b < text.length) s = s + "…";
        return s;
    }

    /**
     * Mine one block of text.
     * @param {string} rawText
     * @param {object} opts  { source: 'abstract'|'fulltext'|'note'|'extra', sourceLabel, ownDOI }
     * @returns {Array} hits
     */
    function mine(rawText, opts = {}) {
        const text = normalise(rawText);
        if (!text) return [];
        const ownDOI = (opts.ownDOI || "").toLowerCase();
        const regions = findStatementRegions(text);
        const refsStart = opts.source === "fulltext" ? findReferencesStart(text) : -1;

        const where = (pos) => {
            for (const [a, b] of regions) if (pos >= a && pos <= b) return "statement";
            if (refsStart >= 0 && pos >= refsStart) return "references";
            return "body";
        };

        const hits = [];
        const push = (hit, start, end) => {
            hits.push(Object.assign(hit, {
                context: where(start),
                source: opts.source || "text",
                sourceLabel: opts.sourceLabel || "",
                snippet: snippetAround(text, start, end),
            }));
        };

        for (const h of HOSTS) {
            h.re.lastIndex = 0;
            let m;
            while ((m = h.re.exec(text))) {
                const hit = h.make(m);
                if (hit) push(hit, m.index, m.index + m[0].length);
            }
        }

        for (const a of ACCESSIONS) {
            a.re.lastIndex = 0;
            let m;
            while ((m = a.re.exec(text))) {
                push({ type: "data", host: a.host, subtype: "Accession", url: a.url(m[1]), label: m[1] },
                    m.index, m.index + m[0].length);
            }
        }

        DOI_RE.lastIndex = 0;
        let m;
        while ((m = DOI_RE.exec(text))) {
            const doi = cleanDOI(m[1]);
            if (!/^10\.\d{4,9}\/\S+/.test(doi)) continue;
            if (doi === ownDOI) continue;
            push({ doi, url: `https://doi.org/${doi}`, label: doi }, m.index, m.index + m[0].length);
        }

        return dedupe(hits);
    }

    const CONTEXT_RANK = { statement: 3, body: 2, references: 1 };

    /** Collapse repeated hits of the same thing, keeping the strongest context. */
    function dedupe(hits) {
        const byKey = new Map();
        for (const h of hits) {
            const key = keyOf(h);
            const prev = byKey.get(key);
            if (!prev || CONTEXT_RANK[h.context] > CONTEXT_RANK[prev.context]) {
                if (prev) h.count = (prev.count || 1) + 1;
                byKey.set(key, h);
            }
            else {
                prev.count = (prev.count || 1) + 1;
            }
        }
        return [...byKey.values()];
    }

    function keyOf(h) {
        if (h.doi) return "doi:" + h.doi.toLowerCase();
        return "url:" + h.url.toLowerCase().replace(/\/+$/, "");
    }

    /** arXiv id from DOI / URL / Extra / archive ID. */
    function findArxivID(...strings) {
        for (const s of strings) {
            if (!s) continue;
            let m = s.match(/10\.48550\/arxiv\.(\d{4}\.\d{4,5})/i)
                || s.match(/arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})/i)
                || s.match(/arxiv:\s*(\d{4}\.\d{4,5})/i);
            if (m) return m[1];
        }
        return null;
    }

    return { mine, normalise, cleanDOI, keyOf, findArxivID, findStatementRegions };
})();

if (typeof module !== "undefined") module.exports = DataCodeExtract;
