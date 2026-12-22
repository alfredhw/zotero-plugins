#!/bin/bash
# In a workflow: commit what tools/plugins.py changed and rebuild the download page.
set -euo pipefail
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git add -A plugins docs updates.json
if git diff --cached --quiet; then echo "Nothing to update"; exit 0; fi
git commit -m "$1"
git pull --rebase origin main
git push origin HEAD:main
# A push from a workflow doesn't rebuild the page by itself
gh api -X POST "repos/$GITHUB_REPOSITORY/pages/builds" || echo "::warning::The download page wasn't rebuilt"
