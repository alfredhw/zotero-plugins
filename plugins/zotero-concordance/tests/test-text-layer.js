// Run with: node tests/test-text-layer.js
const assert = require("assert");
const TL = require("../zotero-text-layer.js");

let passed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log("ok   " + name); }
    catch (e) { console.log("FAIL " + name + "\n     " + e.message); process.exitCode = 1; }
}

const jstor = `Rivers and Memory in the Upper Midwest
Author(s): Jane Smith
Source: Journal of Rivers, Vol. 12, No. 3 (Fall, 1998), pp. 345-367
Published by: University of Chicago Press
Stable URL: https://www.jstor.org/stable/1234567
Accessed: 03-03-2020 17:00 UTC

JSTOR is a not-for-profit service that helps scholars, researchers, and students discover, use, and build upon a wide
range of content in a trusted digital archive. We use information technology and tools to increase productivity and
facilitate new forms of scholarship. For more information about JSTOR, please contact support@jstor.org.

Your use of the JSTOR archive indicates your acceptance of the Terms & Conditions of Use, available at
https://about.jstor.org/terms

University of Chicago Press is collaborating with JSTOR to digitize, preserve and extend access to
Journal of Rivers

This content downloaded from 128.255.6.125 on Tue, 03 Mar 2020 17:00:12 UTC
All use subject to https://about.jstor.org/terms
\f
JOURNAL OF RIVERS
Rivers and Memory in the Upper Midwest
The river shaped the valley and the people who farmed it. Early settlers de-
scribed the flood plain as a garden of the West, a ﬁne and ﬂowing land.
345
This content downloaded from 128.255.6.125 on Tue, 03 Mar 2020 17:00:12 UTC
All use subject to https://about.jstor.org/terms
\f
346 JOURNAL OF RIVERS
Memory of the floods persisted in local newspapers and in oral history.
SMITH:
We remember the water.
SMITH:
It came up fast.
SMITH:
Nobody was ready.
SMITH:
We lost the barn.
This content downloaded from 128.255.6.125 on Tue, 03 Mar 2020 17:00:12 UTC
All use subject to https://about.jstor.org/terms
\f
JOURNAL OF RIVERS
The conclusion returns to the valley.
- 347 -
This content downloaded from 128.255.6.125 on Tue, 03 Mar 2020 17:00:12 UTC
All use subject to https://about.jstor.org/terms
\f
348 JOURNAL OF RIVERS
References
Abbott, A. 1990. Rivers. Chicago.
Brown, B. 1991. Floods. Ames.
This content downloaded from 128.255.6.125 on Tue, 03 Mar 2020 17:00:12 UTC
All use subject to https://about.jstor.org/terms`;

test("JSTOR cover, footers, headers, page numbers, hyphens, ligatures, references", () => {
    const { text, report } = TL.cleanText(jstor);
    assert(!/not-for-profit/.test(text), "cover page left in");
    assert(!/content downloaded/i.test(text), "footer left in");
    assert(!/jstor/i.test(text), "JSTOR text left in: " + text.match(/.*jstor.*/i));
    assert(!/JOURNAL OF RIVERS/.test(text), "running header left in");
    assert(!/^\s*-?\s*34\d\s*-?\s*$/m.test(text), "page number left in");
    assert(/described/.test(text) && !/de-\n/.test(text), "hyphenation not fixed");
    assert(/fine and flowing/.test(text), "ligatures not expanded");
    assert(!/Abbott/.test(text), "references not cut");
    assert(/SMITH:/.test(text), "speaker labels removed");
    assert(/The river shaped the valley/.test(text), "body text lost");
    assert(/conclusion returns/.test(text), "body text lost at end");
    assert(report.jstorCover && report.jstorFooterLines === 10 && report.referencesCut > 0);
    console.log("     " + TL.summarizeReport(report));
});

// Layout as Zotero 7 actually caches a current JSTOR PDF: cover metadata on one line,
// no blank line before the footer, running heads with page numbers attached.
const jstor2 = `A Study of Things Author(s): A. Person Source: Some Review, Vol. 1, No. 2 (Apr., 2002), pp. 10-30 Published by: SAGE Publications, Inc. Stable URL: https://www.jstor.org/stable/1 Accessed: 05-11-2026 16:43 UTC
JSTOR is a not-for-profit service that helps scholars, researchers, and students discover, use, and build upon a wide
range of content in a trusted digital archive. We use information technology and tools to increase productivity and
facilitate new forms of scholarship. For more information about JSTOR, please contact support@jstor.org.
Your use of the JSTOR archive indicates your acceptance of the Terms & Conditions of Use, available at
https://about.jstor.org/terms
SAGE Publications, Inc. is collaborating with JSTOR to digitize, preserve and extend access to Some Review
This content downloaded from 1.2.3.4 on Thu, 05 Nov 2026 16:43:16 UTC
All use subject to https://about.jstor.org/terms


 A STUDY OF THINGS
First page body text about things.
10
This content downloaded from 1.2.3.4 on Thu, 05 Nov 2026 16:43:16 UTC
All use subject to https://about.jstor.org/terms

${[11, 12, 13, 14, 15, 16, 17].map((n) => (n % 2 ? ` THINGS IN A REVIEW ${n}` : ` ${n} SOME REVIEW`) + `\n${["Alpha body.","Beta prose here.","Gamma text.","Delta words.","Zeta words.","Eta words.","Epsilon ends."][n-11]}\nThis content downloaded from 1.2.3.4 on Thu, 05 Nov 2026 16:43:16 UTC\nAll use subject to https://about.jstor.org/terms\n`).join("\n")}
REFERENCES
Author, A. 1999. Book.`;

test("JSTOR, Zotero 7 cache layout", () => {
    const { text, report } = TL.cleanText(jstor2);
    assert(/^A STUDY OF THINGS/.test(text), "should start at the article title, got: " + text.slice(0, 60));
    assert(!/jstor|SOME REVIEW|THINGS IN A REVIEW|Author, A\./i.test(text), text);
    assert(/Epsilon ends\./.test(text));
    console.log("     " + TL.summarizeReport(report));
});

test("text without JSTOR is left alone", () => {
    const plain = "A short essay.\n\nIt mentions JSTOR once, as a database.\n\nThe end.";
    const { text, report } = TL.cleanText(plain);
    assert.strictEqual(text, plain);
    assert(!report.jstorCover);
});

test("a References heading early in the text is not cut", () => {
    const t = "Intro\nReferences\nare discussed here at length.\n" + "Body text. ".repeat(200);
    assert(/Body text/.test(TL.cleanText(t).text));
});

test("compound hyphens with uppercase continuation are kept", () => {
    assert(/Anglo-\nSaxon/.test(TL.cleanText("The Anglo-\nSaxon world").text));
});

test("cleaning steps can be switched off", () => {
    const { text } = TL.cleanText(jstor, { jstor: false, references: false });
    assert(/not-for-profit/.test(text));
    assert(/Abbott/.test(text));
});

test("XML: escaping and invalid control characters", () => {
    const xml = TL.buildDocXML({
        title: "Tom & Jerry <revisited>", authors: ["Müller, Jürgen"], pubDate: "1998",
        keywords: ["a&b"], extras: { doi: "10.1/x", cleaning: "x" },
        text: "bad\u0000chars\u0007 here \uD800 & <tags> “quotes” Ἀριστοτέλης"
    });
    assert(/<title>Tom &amp; Jerry &lt;revisited&gt;<\/title>/.test(xml));
    assert(!/[\u0000\u0007\uD800]/.test(xml));
    assert(/<keyword>a&amp;b<\/keyword>/.test(xml));
    assert(/Ἀριστοτέλης/.test(xml));
    assert(/<doi>10.1\/x<\/doi>/.test(xml));
    assert(!/<url>/.test(xml), "empty extras should be omitted");
});

test("XML parses (well-formed) with python's parser", () => {
    const { execFileSync } = require("child_process");
    const fs = require("fs");
    const xml = TL.buildDocXML({ title: "T", authors: [], text: TL.cleanText(jstor).text + "\u0001 & < >" });
    fs.writeFileSync("/tmp/tl-test.xml", xml);
    execFileSync("python3", ["-c", "import xml.dom.minidom,sys; xml.dom.minidom.parse('/tmp/tl-test.xml')"]);
});

test("pubDateFromParts", () => {
    assert.strictEqual(TL.pubDateFromParts({ year: 2019, month: 4, day: 1 }), "2019-05-01");
    assert.strictEqual(TL.pubDateFromParts({ year: "1998" }), "1998");
    assert.strictEqual(TL.pubDateFromParts({ year: 850, month: 0 }), "0850-01");
    assert.strictEqual(TL.pubDateFromParts({}), "");
});

test("sortDocuments by pubDate puts undated last and is stable", () => {
    const docs = [{ title: "b", pubDate: "2001" }, { title: "a", pubDate: "" }, { title: "c", pubDate: "1999-02" }, { title: "d", pubDate: "2001" }];
    assert.deepStrictEqual(TL.sortDocuments(docs, "pubDate").map((d) => d.title), ["c", "b", "d", "a"]);
    assert.deepStrictEqual(TL.sortDocuments(docs, "none").map((d) => d.title), ["b", "a", "c", "d"]);
});

test("formatCreator and slug", () => {
    assert.strictEqual(TL.formatCreator({ firstName: "Jane", lastName: "Smith" }), "Smith, Jane");
    assert.strictEqual(TL.formatCreator({ lastName: "UNESCO", fieldMode: 1 }), "UNESCO");
    assert.strictEqual(TL.slug("Café “Résumé”: a study!"), "Cafe-Resume-a-study");
    assert.strictEqual(TL.slug("Ἀριστοτέλης"), "document");
});

process.on("exit", () => console.log(`\n${passed} passed`));

// ---- page breaks -----------------------------------------------------------
test("page breaks: kept as \\f lines on request, page count right after cover cut", () => {
    const pages = [
        "Cover Title Author(s): X\nJSTOR is a not-for-profit service that helps scholars.\nYour use of the JSTOR archive indicates your acceptance of the Terms & Conditions of Use, available at\nhttps://about.jstor.org/terms\nPress is collaborating with JSTOR to digitize, preserve and extend access to Review\nThis content downloaded from 1.1.1.1 on Mon, 01 Jan 2024 UTC\nAll use subject to https://about.jstor.org/terms\n\n",
        "REVIEW\nFirst page of the article mentions rivers.\n1\n\n",
        "REVIEW\nSecond page talks about mills and rivers.\n2\n\n",
        "REVIEW\nThird page concludes.\nhttp://www.jstor.org\n\n"
    ];
    const raw = pages.join("\f");
    const kept = TL.cleanText(raw, { keepPageBreaks: true }).text;
    const parts = kept.split("\f");
    assert.strictEqual(parts.length, 4, "expected 4 page segments, got " + parts.length + ": " + JSON.stringify(kept));
    assert(/First page/.test(parts[1]) && /Second page/.test(parts[2]) && /Third page/.test(parts[3]));
    assert(!/REVIEW/.test(kept), "running head left in");
    const flat = TL.cleanText(raw).text;
    assert(!/\f/.test(flat) && /First page[\s\S]*Third page/.test(flat));
});

test("old-style JSTOR footer on page 2 does not trigger cutting page 1", () => {
    const raw = "Cover\nJSTOR is a not-for-profit service.\nhttp://www.jstor.org\n\fPage one body that must survive.\nhttp://www.jstor.org\n\fPage two.";
    const t = TL.cleanText(raw).text;
    assert(/Page one body that must survive/.test(t), t);
});
