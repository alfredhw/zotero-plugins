/* Data & Code Finder — settings pane
 *
 * Zotero 11's platform blocks inline handlers (oncommand="…") in its own pages, so the
 * button is wired up here. Zotero runs this file before it adds the pane's markup to the
 * page, hence listening on the document.
 */
document.addEventListener("command", (event) => {
    if (event.target.id === "dcf-clear-cache") Zotero.DataCodeFinder?.clearCache();
});
