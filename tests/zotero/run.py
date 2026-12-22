#!/usr/bin/env python3
"""Install the plugins in a real, throwaway Zotero and use them.

    tests/zotero/run.py            the newest Zotero release
    tests/zotero/run.py 12.0       that release (betas work too)

Exits with 1 if anything fails. Screenshots and Zotero's log go to test-results/.
Needs Linux with xvfb, curl, xz, zip and the usual Firefox libraries.
"""

import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SCRIPT = os.path.join(HERE, "headless-zotero.sh")
WORK = os.environ.setdefault("ZT", os.path.join(tempfile.gettempdir(), "zotero-headless"))
RESULTS = os.path.join(ROOT, "test-results")
PORT = 8124


class FakeVoyant(http.server.BaseHTTPRequestHandler):
    """Accepts an upload the way Voyant does, so tests send nothing to the public server."""

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        ok = self.path == "/trombone" and b"The mill stood by the river" in body
        reply = json.dumps({"corpus": {"metadata": {"id": "test"}}} if ok else {}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(reply)

    def log_message(self, *args):
        pass


def zotero(*args, **kw):
    return subprocess.run(["bash", SCRIPT, *args], text=True, **kw)


def start(command, version, xpis):
    for attempt in range(2):
        if zotero(command, version, *xpis).returncode == 0:
            return
    sys.exit(f"Zotero {version} didn't start")


def run(script):
    """Run a script inside Zotero and return its list of checks."""
    with open(os.path.join(HERE, script), encoding="utf-8") as f:
        code = (f"const FIXTURES = {json.dumps(os.path.join(HERE, 'fixtures'))};\n"
                f"const VOYANT = 'http://127.0.0.1:{PORT}/';\n" + f.read())
    with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8") as f:
        f.write(code)
        f.flush()
        out = zotero("run", f.name, capture_output=True, env={**os.environ, "T": "300"}).stdout
    try:
        reply = json.loads(out)
    except ValueError:
        return [{"name": script, "ok": False, "detail": "no answer from Zotero"}]
    if not reply["ok"]:
        return [{"name": script, "ok": False, "detail": reply["error"]}]
    return reply["result"]


def main():
    version = sys.argv[1] if len(sys.argv) > 1 else zotero("latest", capture_output=True).stdout.strip()
    os.makedirs(RESULTS, exist_ok=True)
    os.environ["STRICT"] = "1"
    dist = os.path.join(WORK, "xpi")
    # Built as if this Zotero were supported already, since that is the question
    xpis = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "plugins.py"), "build", "--out", dist,
                           "--max", version.split(".")[0] + ".*"], check=True, capture_output=True, text=True).stdout.split("\n")
    xpis = [x for x in xpis if x]

    server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), FakeVoyant)
    threading.Thread(target=server.serve_forever, daemon=True).start()

    start("start", version, xpis)
    checks = run("smoke.js")
    if any(not c["ok"] for c in checks):
        zotero("shot", os.path.join(RESULTS, f"zotero-{version}.png"), capture_output=True)
    time.sleep(6)
    start("restart", version, xpis)
    checks += run("restart.js")
    log = zotero("log", version, capture_output=True).stdout
    zotero("stop")

    for problem in ("Error running bootstrap", "untrusted URI"):
        if problem in log:
            checks.append({"name": "Zotero's log", "ok": False, "detail": problem})
    failed = [c for c in checks if not c["ok"]]
    lines = [f"Zotero {version}: " + (f"{len(failed)} of {len(checks)} checks failed" if failed
                                      else f"all {len(checks)} checks passed"), ""]
    lines += [f"- {'✅' if c['ok'] else '❌'} {c['name']}" + (f": {c['detail']}" if c["detail"] else "") for c in checks]
    report = "\n".join(lines)
    print(report)
    with open(os.path.join(RESULTS, f"zotero-{version}.md"), "w", encoding="utf-8") as f:
        f.write(report + "\n")
    with open(os.path.join(RESULTS, f"zotero-{version}.log"), "w", encoding="utf-8") as f:
        f.write(log)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
