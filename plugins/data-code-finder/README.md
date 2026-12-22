# Data & Code Finder (Zotero plugin)

Finds the datasets and code behind items in your Zotero library and shows the evidence for each link, in a **Data & Code** section of the item pane.

Version 0.2.0 is a ground-up rewrite of the 0.1.x "Dataset & Code Finder".

## How it looks for data and code

The plugin works through the evidence from strongest to weakest:

1. **The paper itself.** Zotero's indexed full text, the abstract, child notes and the Extra field are scanned for:
   - Data and Code Availability statements (and similar headings)
   - repository links: GitHub, GitLab, Bitbucket, Codeberg, Hugging Face, Code Ocean, Software Heritage, Zenodo, Dryad, Dataverse, OSF, figshare, Kaggle, OpenNeuro, Mendeley Data, PhysioNet, ICPSR
   - accession numbers: GEO, BioProject/ENA, ArrayExpress, EMPIAR
   - DOIs

   The plugin records whether each link appeared in an availability statement, in the body text or in the reference list.
2. **Registries.** If the item has a DOI, the plugin checks:
   - DataCite: datasets and software whose records point at the paper
   - Crossref: the paper's `relation` links and its reference list
   - ScholeXplorer, OpenAIRE's database of links between papers, data and software

   For arXiv items it also checks Hugging Face Papers.
3. **Possible matches** (only when you click). A DataCite search by title, kept only if the title is similar or an author's surname matches. These results are labeled as unverified.

A DOI found in the text or reference list is kept only if DataCite says it is data or software. A single batched DataCite call checks this, so ordinary article citations are dropped.

Each result shows its evidence as chips, such as "Availability statement", "DataCite: IsCitedBy", "ScholeXplorer: cites" or "Cited in reference list". When the link came from the paper's text, the surrounding sentence is shown too. The colored bar on each card shows how strong the evidence is: green for strong, blue for good, grey for a passing mention, dashed orange for a possible match. The footer lists every source that was checked and what each one returned.

## Using it

- **Item pane:** select an item and open the Data & Code section. Lookups run automatically and are saved for 30 days. Use the ↻ button in the section header to check again.
- **Add & relate:** adds the dataset or code to the paper's collections and links the two as related items. DOIs go through Zotero's own DOI lookup, so the item type and creators come out right. GitHub repositories become Software (computer program) items with metadata from GitHub's API.
- **Whole collections or selections:**
  - Right-click selected items and choose **Find Data & Code**.
  - Right-click a collection and choose **Find Data & Code for These Items**.

  To see the results at a glance, turn on the **Data & Code** column: right-click the column header in the item list.
- **Settings** (Zotero Settings → Data & Code):
  - turn automatic lookup on or off
  - turn ScholeXplorer and Hugging Face on or off
  - an email address for Crossref's "polite pool" (faster, more reliable service for identified users)
  - how many days to reuse saved results
  - clear saved results

## Good to know

- Full text matters most. If a PDF hasn't been indexed, the section says so. Reindex it (right-click the attachment → Reindex Item) and check again.
- Without a DOI, only the paper's own text is checked.
- ScholeXplorer's v3 API is still in beta, and its coverage has changed over time, so it is treated as one source among several.
- Papers with Code shut down in July 2025. Hugging Face Papers is its successor, but it only covers arXiv papers.
- Saved results are stored in `data-code-finder-cache.json` in the Zotero data directory.

## Files

```
bootstrap.js            plugin lifecycle
content/extract.js      text mining (no Zotero calls; testable on its own)
content/sources.js      DataCite, Crossref, ScholeXplorer, Hugging Face, GitHub
content/datacode.js     evidence merging and scoring, cache, item pane, column, scan, add & relate
content/preferences.js  the settings pane's button
content/pane.css        styles (follows Zotero's light and dark themes)
locale/en-US/*.ftl      section and menu labels
preferences.xhtml       settings pane
```

## Installing

Download it from [the plugins page](https://alfredhw.github.io/zotero-plugins/), which has the steps. Zotero keeps it up to date after that.

If the old **Dataset & Code Finder** (0.1.x) is installed, remove it first in Tools → Plugins. It has a different ID, so the two would sit side by side.

## Building

```
python3 tools/plugins.py build data-code-finder      # from the top of the repository; writes to dist/
```

## Version history

- 0.2.2 (2026-12-22): updates now come from the shared plugins page.
- 0.2.1 (2026-12-22): works in Zotero 11, including its extra windows and library tabs. The Add & relate and Show buttons no longer disappear when you come back to an item. Needs Zotero 10 or later.
- 0.2.0 (2026-12-06): rewrite.
