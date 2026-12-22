/* Data & Code Finder — bootstrap (Zotero 11 and 10) */

var DataCode, DataCodeExtract, DataCodeSources;

function install(data, reason) {}

async function startup({ id, version, rootURI }, reason) {
    // Zotero 11's platform refuses to load scripts from inside an .xpi without allowUnsafeURL
    for (const file of ["extract.js", "sources.js", "datacode.js"]) {
        Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/" + file,
            { target: globalThis, allowUnsafeURL: true });
    }
    // Before the wait below, since onMainWindowLoad() can run during it and needs rootURI
    DataCode.init({ id, version, rootURI });

    if (Zotero.uiReadyPromise) await Zotero.uiReadyPromise;

    await DataCode.startup();
    DataCode.log("started, version " + version);
}

function onMainWindowLoad({ window }) {
    DataCode?.addToWindow(window);
}

function onMainWindowUnload({ window }) {
    DataCode?.removeFromWindow(window);
}

async function shutdown(data, reason) {
    if (reason === APP_SHUTDOWN) {
        await DataCode?.flushCache();
        return;
    }
    await DataCode?.shutdown();
    DataCode = undefined;
    DataCodeExtract = undefined;
    DataCodeSources = undefined;
}

function uninstall(data, reason) {}
