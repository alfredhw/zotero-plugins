#!/bin/bash
# The quick tests, outside Zotero. They send nothing to the Voyant server.
cd "$(dirname "$0")/.." || exit 1
fail=0
for t in plugins/*/tests/test-*.js; do
	[[ $t == *test-integration-mock.js ]] && continue  # uploads to voyant-tools.org; run by hand
	echo "== $t"
	node "$t" || fail=1
done
exit $fail
