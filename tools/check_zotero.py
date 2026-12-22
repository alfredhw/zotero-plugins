#!/usr/bin/env python3
"""Test the plugins in the newest Zotero, and in the next major version's beta if there is one.
Opens an issue when there is something to do. Used by .github/workflows/check-zotero.yml.

    tools/check_zotero.py            test and report
    tools/check_zotero.py --approve  test the newest release, then mark it as supported
"""

import datetime
import json
import os
import subprocess
import sys

import plugins

ROOT = plugins.ROOT
RUN = os.path.join(ROOT, "tests", "zotero", "run.py")
APPROVE = f"https://github.com/{plugins.REPO}/actions/workflows/approve-zotero.yml"


def latest(*channel):
    script = os.path.join(ROOT, "tests", "zotero", "headless-zotero.sh")
    return subprocess.run(["bash", script, "latest", *channel], check=True, capture_output=True, text=True).stdout.strip()


def major(version):
    return int(version.split(".")[0])


def passes(version):
    """Two tries, so that one slow start on a shared machine isn't reported as a problem."""
    return any(subprocess.run([sys.executable, RUN, version]).returncode == 0 for _ in range(2))


def report(version):
    p = os.path.join(ROOT, "test-results", f"zotero-{version}.md")
    return plugins.read(p) if os.path.exists(p) else "Zotero didn't start. See the workflow's log."


def gh(*args):
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def issue(title, body):
    """One issue per finding, even after it's closed."""
    known = json.loads(gh("issue", "list", "--state", "all", "--limit", "500", "--json", "title"))
    if not any(i["title"] == title for i in known):
        gh("issue", "create", "--title", title, "--body", body)


def ready_title(m):
    return f"Zotero {m} is out and the plugins work in it"


def record(version):
    plugins.write(plugins.path("docs", "status.json"),
                  json.dumps({"zotero": version, "checked": str(datetime.date.today())}) + "\n")
    plugins.update_page()


def main():
    release = latest()
    supported = min(plugins.majors(n)[1] for n in plugins.NAMES)

    if "--approve" in sys.argv:
        if not passes(release):
            sys.exit(f"The plugins don't pass their tests in Zotero {release}, so nothing was changed.")
        if major(release) > supported:
            plugins.support(release)
            plugins.update_feed()
        record(release)
        for i in json.loads(gh("issue", "list", "--json", "number,title")):
            if i["title"] == ready_title(major(release)):
                gh("issue", "close", str(i["number"]), "--comment", "Approved. Installed copies will pick this up.")
        return

    if not passes(release):
        issue(f"Problems in Zotero {release}", report(release))
    elif major(release) > supported:
        issue(ready_title(major(release)),
              f"Zotero {release} turns the plugins off until they are marked as compatible. All the tests passed in it.\n\n"
              f"**To switch them on for everyone:** open [Approve the newest Zotero]({APPROVE}) and press "
              f"**Run workflow**.\n\n{report(release)}")
    else:
        record(release)

    beta = latest("beta")
    if major(beta) > major(release) and not passes(beta):
        # The major version alone in the title, so that each new beta doesn't open another issue
        issue(f"Problems in the Zotero {major(beta)} beta", report(beta))


if __name__ == "__main__":
    main()
