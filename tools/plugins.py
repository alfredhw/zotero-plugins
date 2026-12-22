#!/usr/bin/env python3
"""Build the plugins, keep the update feed and the download page in step, and mark new
Zotero versions as supported.

    tools/plugins.py list                     name, version and supported Zotero versions
    tools/plugins.py build [NAME ...]         write the .xpi files to dist/
    tools/plugins.py check                    look for mistakes before publishing
    tools/plugins.py feed                     bring updates.json and the page up to date
    tools/plugins.py support 12               mark Zotero 12 as supported, without a new release
    tools/plugins.py notes NAME               the newest entry in a plugin's version history

Installed copies read updates.json from the main branch, so what is on main is live.
"""

import argparse
import datetime
import json
import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = "alfredhw/zotero-plugins"
FEED_URL = f"https://raw.githubusercontent.com/{REPO}/main/updates.json"
NAMES = ["zotero-timeline", "zotero-concordance", "zotero-to-voyant", "data-code-finder"]
# Not needed in Zotero
LEAVE_OUT = re.compile(r"(^|/)(\.|tests/|README\.md$|content/test)")
SHARED = [("zotero-concordance/zotero-text-layer.js", "zotero-to-voyant/zotero-text-layer.js")]


def path(*parts):
    return os.path.join(ROOT, *parts)


def read(p):
    with open(p, encoding="utf-8") as f:
        return f.read()


def write(p, text):
    with open(p, "w", encoding="utf-8") as f:
        f.write(text)


def dump(data):
    return json.dumps(data, indent=2, ensure_ascii=False) + "\n"


def manifest(name):
    return json.loads(read(path("plugins", name, "manifest.json")))


def zotero(m):
    return m["applications"]["zotero"]


def tag(name, version):
    return f"{name}-v{version}"


def download_url(name, version):
    return f"https://github.com/{REPO}/releases/download/{tag(name, version)}/{name}-{version}.xpi"


def build(name, out, max_version=None):
    folder = path("plugins", name)
    m = manifest(name)
    if max_version:
        zotero(m)["strict_max_version"] = max_version
    files = []
    for base, _, names in os.walk(folder):
        for n in names:
            rel = os.path.relpath(os.path.join(base, n), folder).replace(os.sep, "/")
            if not LEAVE_OUT.search(rel):
                files.append(rel)
    os.makedirs(out, exist_ok=True)
    target = os.path.join(out, f"{name}-{m['version']}.xpi")
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        for rel in sorted(files):
            # A fixed date, so the same source always gives the same file
            info = zipfile.ZipInfo(rel, (2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            if rel == "manifest.json":
                data = dump(m).encode()
            else:
                with open(os.path.join(folder, rel), "rb") as f:
                    data = f.read()
            z.writestr(info, data)
    return target


def load_feed():
    p = path("updates.json")
    return json.loads(read(p)) if os.path.exists(p) else {"addons": {}}


def feed_entries(feed, m):
    return feed["addons"].get(zotero(m)["id"], {}).get("updates", [])


def update_feed():
    """Add or refresh the entry for each plugin's current version. Older entries stay, for
    people on older versions of Zotero."""
    feed = load_feed()
    for name in NAMES:
        m = manifest(name)
        z = zotero(m)
        entry = {
            "version": m["version"],
            "update_link": download_url(name, m["version"]),
            "applications": {"zotero": {
                "strict_min_version": z["strict_min_version"],
                "strict_max_version": z["strict_max_version"],
            }},
        }
        old = [e for e in feed_entries(feed, m) if e["version"] != m["version"]]
        feed["addons"][z["id"]] = {"updates": old + [entry]}
    write(path("updates.json"), dump(feed))


def majors(name):
    z = zotero(manifest(name))
    low = int(z["strict_min_version"].split(".")[0]) + 1 if ".999" in z["strict_min_version"] \
        else int(z["strict_min_version"].split(".")[0])
    return low, int(z["strict_max_version"].split(".")[0])


def fill(html, marker, content):
    pattern = re.compile(rf"(<!--{re.escape(marker)}-->).*?(<!--/-->)", re.S)
    if not pattern.search(html):
        sys.exit(f"docs/index.html has no <!--{marker}--> marker")
    return pattern.sub(lambda m: m[1] + content + m[2], html)


def update_page():
    p = path("docs", "index.html")
    if not os.path.exists(p):
        return
    html = read(p)
    for name in NAMES:
        m = manifest(name)
        html = fill(html, f"download {name}",
                    f'<a class="button" href="{download_url(name, m["version"])}">Download '
                    f'{m["name"].replace("&", "&amp;")}</a> <span class="label">Version {m["version"]}</span>')
    low, high = max(majors(n)[0] for n in NAMES), min(majors(n)[1] for n in NAMES)
    versions = [str(v) for v in range(low, high + 1)]
    text = versions[0] if len(versions) == 1 else ", ".join(versions[:-1]) + " and " + versions[-1]
    html = fill(html, "versions", "Zotero " + text)
    status = path("docs", "status.json")
    if os.path.exists(status):
        s = json.loads(read(status))
        day = datetime.date.fromisoformat(s["checked"])
        html = fill(html, "checked", f"Last tested in Zotero {s['zotero']}, {day.day} {day:%b %Y}")
    write(p, html)


def support(version):
    """Raise the maximum Zotero version without a new plugin version."""
    major = int(version.split(".")[0])
    for name in NAMES:
        if major < majors(name)[1]:
            sys.exit(f"{name} already supports Zotero {majors(name)[1]}")
        m = manifest(name)
        zotero(m)["strict_max_version"] = f"{major}.*"
        write(path("plugins", name, "manifest.json"), dump(m))
        print(f"{name} {m['version']}: up to Zotero {major}")


def notes(name):
    m = re.search(r"## Version history\n+(- .*?)(?=\n- |\n\n|\Z)", read(path("plugins", name, "README.md")), re.S)
    return re.sub(r"^- \S+ \([^)]*\)(:| —)\s*", "", m[1]) if m else ""


def check():
    problems = []
    for a, b in SHARED:
        if read(path("plugins", a)) != read(path("plugins", b)):
            problems.append(f"{a} and {b} should be identical")
    for name in NAMES:
        m = manifest(name)
        z = zotero(m)
        if z["update_url"] != FEED_URL:
            problems.append(f"{name}: update_url is not {FEED_URL}")
        if not re.fullmatch(r"\d+\.\*", z["strict_max_version"]):
            problems.append(f"{name}: strict_max_version should look like 11.*")
        if f"- {m['version']} " not in read(path("plugins", name, "README.md")):
            problems.append(f"{name}: the README's version history has no entry for {m['version']}")
    for base, dirs, names in os.walk(path("plugins")):
        for n in names:
            if n.endswith((".js", ".json", ".xhtml", ".html", ".md", ".ftl")):
                p = os.path.join(base, n)
                if re.search(r"/Users/|/home/", read(p)):
                    problems.append(f"{os.path.relpath(p, ROOT)} contains a personal path")
    return problems


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=["list", "build", "check", "feed", "support", "notes"])
    ap.add_argument("args", nargs="*")
    ap.add_argument("--out", default=path("dist"), help="where build puts the files")
    ap.add_argument("--max", help="for tests: build with this maximum Zotero version")
    a = ap.parse_args()
    unknown = [n for n in a.args if n not in NAMES] if a.command in ("build", "notes") else []
    if unknown:
        sys.exit(f"No plugin called {', '.join(unknown)}. There are: {', '.join(NAMES)}")

    if a.command == "list":
        for name in NAMES:
            low, high = majors(name)
            print(name, manifest(name)["version"], f"{low}-{high}")
    elif a.command == "build":
        for name in a.args or NAMES:
            print(build(name, a.out, a.max))
    elif a.command == "check":
        problems = check()
        print("\n".join(problems) or "No problems found")
        sys.exit(1 if problems else 0)
    elif a.command == "feed":
        update_feed()
        update_page()
    elif a.command == "support":
        support(a.args[0])
        update_feed()
        update_page()
    elif a.command == "notes":
        print(notes(a.args[0]))


if __name__ == "__main__":
    main()
