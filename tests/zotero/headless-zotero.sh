#!/bin/bash
# Run plugins in a real, disposable Zotero in the cloud sandbox and drive it with JavaScript.
#
#   headless-zotero.sh start VERSION a.xpi [b.xpi ...]   e.g. start 11.0 ./my-plugin-0.1.0.xpi
#   headless-zotero.sh restart VERSION a.xpi [...]       same, keeping the library and session
#   headless-zotero.sh run script.js                     run JS inside Zotero, print what it returns
#   headless-zotero.sh shot out.png                      screenshot
#   headless-zotero.sh log VERSION                       errors from Zotero's debug log
#   headless-zotero.sh stop
#   headless-zotero.sh latest [beta]                     newest release (or beta) version
#
# VERSION is a release or beta version. Test the new major version and the previous one.
# STRICT=1 also turns on the script-loading rule that Zotero 11 has relaxed for now, so code
# that will break when Zotero stops relaxing it breaks today.
# For screenshots, SCREEN=2400x1500 SCALE=1.6 gives a sharper picture.
# "run" puts test-lib.js in front of your script and needs the test-only harness plugin,
# which start installs. Never install the harness in anyone's real Zotero: it runs any code
# sent to it.
# Needs curl, xz, zip, Xvfb, python3; certutil (libnss3-tools) behind a TLS-inspecting proxy;
# ImageMagick for screenshots. Pipe nothing into or out of "start".
R=${ZT:-/tmp/zotero-headless}
HERE=$(cd "$(dirname "$0")" && pwd)
cmd=$1; shift

post() { curl -s --noproxy '*' -m "${T:-60}" -H 'Content-Type: text/plain' --data-binary @- http://127.0.0.1:23119/test/eval; }

stop() {
	pkill -f "$R/app-" 2>/dev/null; pkill -x zotero-bin 2>/dev/null; sleep 2
	pkill -9 -x zotero-bin 2>/dev/null; pkill -f 'Xvfb :77' 2>/dev/null; sleep 1
}

start() {
	local v=$1 keep=$2; shift 2
	local app=$R/app-$v profile=$R/profile-$v data=$R/data-$v
	mkdir -p "$R"
	if [ ! -x "$app/zotero" ]; then
		echo "Downloading Zotero $v..."
		mkdir -p "$app"
		local channel=release url_v=${v//+/%2B}
		[[ $v == *beta* ]] && channel=beta
		curl -sSfL "https://download.zotero.org/client/$channel/$url_v/Zotero-${url_v}_linux-x86_64.tar.xz" \
			| tar -xJ -C "$app" --strip-components=1 || { rm -rf "$app"; exit 1; }
	fi
	stop
	[ "$keep" = keep ] || rm -rf "$profile" "$data"
	mkdir -p "$profile/extensions" "$data"
	cat > "$profile/user.js" <<PREFS
user_pref("extensions.zotero.dataDir", "$data");
user_pref("extensions.zotero.useDataDir", true);
user_pref("extensions.zotero.httpServer.localAPI.enabled", true);
user_pref("extensions.autoDisableScopes", 0);
user_pref("extensions.update.enabled", false);
user_pref("app.update.enabled", false);
user_pref("extensions.zotero.automaticScraperUpdates", false);
user_pref("extensions.zotero.firstRun2", false);
user_pref("extensions.zoteroOpenOfficeIntegration.skipInstallation", true);
PREFS
	[ -n "$STRICT" ] && echo 'user_pref("security.allow_unsafe_subscript_loads", false);' >> "$profile/user.js"
	[ -n "$SCALE" ] && echo "user_pref(\"layout.css.devPixelsPerPx\", \"$SCALE\");" >> "$profile/user.js"
	# Trust the sandbox's proxy, so that plugins can reach the web
	if [ -f /root/.ccr/ca-bundle.crt ] && [ ! -f "$profile/cert9.db" ] && command -v certutil >/dev/null; then
		certutil -N -d "sql:$profile" --empty-password </dev/null
		csplit -sz -f "$R/ca-" /root/.ccr/ca-bundle.crt '/BEGIN CERTIFICATE/' '{*}'
		for f in "$R"/ca-*; do
			openssl x509 -noout -subject -in "$f" 2>/dev/null | grep -qi 'anthropic' \
				&& certutil -A -d "sql:$profile" -n "$(basename "$f")" -t C,, -i "$f"
		done
		rm -f "$R"/ca-*
	fi
	rm -f "$profile"/extensions/*.xpi "$profile/extensions.json" "$profile/addonStartup.json.lz4" "$R/harness.xpi"
	(cd "$HERE/harness" && zip -qX "$R/harness.xpi" ./*)
	for x in "$R/harness.xpi" "$@"; do
		local id
		id=$(unzip -p "$x" manifest.json | python3 -Ic "import json,sys;print(json.load(sys.stdin)['applications']['zotero']['id'])")
		cp "$x" "$profile/extensions/$id.xpi"
	done
	Xvfb :77 -screen 0 ${SCREEN:-1500x950}x24 >/dev/null 2>&1 </dev/null &
	sleep 1
	(cd "$app" && DISPLAY=:77 exec nohup ./zotero -profile "$profile" -ZoteroDebugText) >"$R/log-$v" 2>&1 </dev/null &
	for _ in $(seq 1 60); do
		sleep 1
		echo 'await Zotero.uiReadyPromise; return Zotero.version' | T=20 post | grep -q '"ok": *true' && { echo "Zotero $v is up"; return; }
	done
	echo "Zotero $v didn't start; see $R/log-$v" >&2; exit 1
}

case "$cmd" in
	start) v=$1; shift; start "$v" fresh "$@" ;;
	restart) v=$1; shift; start "$v" keep "$@" ;;
	run) cat "$HERE/test-lib.js" "$1" | post; echo ;;
	shot) DISPLAY=:77 import -window root "$1" && echo "$1" ;;
	log) grep -nE "^zotero\(1\)|Error running bootstrap|untrusted URI" "$R/log-$1" | cut -c1-300 | tail -30 ;;
	stop) stop ;;
	latest) curl -sI "https://www.zotero.org/download/client/dl?channel=${1:-release}&platform=linux-x86_64" \
		| grep -i '^location' | sed -E 's#.*/client/[a-z]+/([^/]+)/.*#\1#; s/%2B/+/g' | tr -d '\r' ;;
	*) sed -n '2,24p' "$0"; exit 2 ;;
esac
