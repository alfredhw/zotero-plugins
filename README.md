# Zotero plugins

Four free plugins for Zotero 10 and 11. **To download and install them, go to [alfredhw.github.io/zotero-plugins](https://alfredhw.github.io/zotero-plugins/).**

| Plugin | What it does |
|---|---|
| [Zotero Timeline](plugins/zotero-timeline) | Lays out your items by date |
| [Zotero Concordance](plugins/zotero-concordance) | Shows every use of a word, in context and over time |
| [Zotero to Voyant](plugins/zotero-to-voyant) | Opens a selection of items in Voyant Tools |
| [Data & Code Finder](plugins/data-code-finder) | Finds the datasets and code behind a paper |

Something not working? [Open an issue](https://github.com/alfredhw/zotero-plugins/issues).

The rest of this page is for whoever maintains the plugins.

## When a new Zotero comes out

Stable Zotero turns off any plugin that isn't marked as working with its major version. Every Monday, [Check new Zotero versions](https://github.com/alfredhw/zotero-plugins/actions/workflows/check-zotero.yml) installs the plugins in the newest real Zotero, and in the beta of the next major version if there is one, and uses them.

- **A new major version passes:** an issue says so. Open [Approve the newest Zotero](https://github.com/alfredhw/zotero-plugins/actions/workflows/approve-zotero.yml) and press **Run workflow**. It tests once more and then marks all four plugins as compatible. Copies already installed switch back on when Zotero next checks for updates. No new downloads are needed.
- **Something fails:** an issue lists what broke. Fix it and publish the plugin as below.

## Publishing a change to a plugin

1. Change the plugin in `plugins/`.
2. Raise `version` in its `manifest.json`, and add a line to the version history in its README.
3. Push to `main`.

[Publish](https://github.com/alfredhw/zotero-plugins/actions/workflows/publish.yml) tests the plugins in Zotero 11 and 10, makes the release, and updates `updates.json` and the download page. Installed copies pick up the new version by themselves. If the tests fail, nothing is published.

`updates.json` is live: every installed copy reads it from `main`. Don't move or rename it, or the repository.

## Working on them locally

```
python3 tools/plugins.py build        # .xpi files in dist/
python3 tools/plugins.py check        # look for mistakes
tests/run-unit.sh                     # quick tests, needs Node
python3 tests/zotero/run.py           # the full test in the newest Zotero, on Linux
```

There is nothing to compile. `zotero-text-layer.js` is used by both Concordance and Voyant; keep the two copies the same.

## License

[MIT](LICENSE). Zotero Timeline includes [vis-timeline](https://visjs.github.io/vis-timeline/), which has its own license in `plugins/zotero-timeline/content/vendor/`. These plugins aren't made or endorsed by Zotero or Voyant Tools.
