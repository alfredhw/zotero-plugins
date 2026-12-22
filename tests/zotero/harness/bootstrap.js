/* Test-only plugin: runs JavaScript posted to /test/eval inside Zotero.
 * For the disposable Zotero that headless-zotero.sh starts. Never install it anywhere else. */

function install() {}
function uninstall() {}
function onMainWindowLoad() {}
function onMainWindowUnload() {}

function startup() {
	Zotero.Server.Endpoints['/test/eval'] = class {
		supportedMethods = ['POST'];
		supportedDataTypes = ['text/plain'];

		async init({ data }) {
			let reply;
			try {
				let sandbox = new Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), {
					freezeBuiltins: false,
					wantGlobalProperties: ['ChromeUtils', 'fetch', 'TextEncoder', 'URL', 'URLSearchParams'],
				});
				Object.assign(sandbox, { Zotero, Services, IOUtils, PathUtils, setTimeout, clearTimeout });
				let result = await Cu.evalInSandbox(`(async () => {${data}\n})()`, sandbox);
				reply = { ok: true, result: result === undefined ? null : result };
			}
			catch (e) {
				reply = { ok: false, error: String(e), stack: String(e?.stack).slice(0, 1500) };
			}
			return [200, 'application/json', JSON.stringify(reply, null, 1)];
		}
	};
}

function shutdown() {
	delete Zotero.Server.Endpoints['/test/eval'];
}
