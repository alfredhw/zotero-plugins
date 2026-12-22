#!/bin/bash
# Make a GitHub release for each plugin version that doesn't have one yet.
# Used by .github/workflows/publish.yml after the tests pass. Needs gh.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
problems=0

# Everything in the .xpi except the manifest, whose Zotero limit may change without a release
contents() { python3 -c 'import sys,zipfile,hashlib
z=zipfile.ZipFile(sys.argv[1])
print(*(f"{n} {hashlib.sha256(z.read(n)).hexdigest()}" for n in sorted(z.namelist()) if n!="manifest.json"),sep="\n")' "$1"; }

python3 tools/plugins.py list > "$tmp/list"
while read -r name version _; do
	tag="$name-v$version"
	xpi=$(python3 tools/plugins.py build "$name")
	if gh release view "$tag" >/dev/null 2>&1; then
		gh release download "$tag" --pattern '*.xpi' --output "$tmp/$tag.xpi"
		if [ "$(contents "$xpi")" != "$(contents "$tmp/$tag.xpi")" ]; then
			echo "::error::$name changed since $version was released. Raise the version in its manifest.json."
			problems=1
		fi
	else
		title=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["name"])' "plugins/$name/manifest.json")
		python3 tools/plugins.py notes "$name" > "$tmp/notes"
		printf '\n\nTo install: https://alfredhw.github.io/zotero-plugins/\n' >> "$tmp/notes"
		gh release create "$tag" "$xpi" --target "$(git rev-parse HEAD)" --title "$title $version" --notes-file "$tmp/notes"
	fi
done < "$tmp/list"
exit $problems
