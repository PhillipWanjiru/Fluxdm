/* FluxDM — electron/preload.js
 * What the page can ask of the main process, and nothing else: the daemon's API token, and the system's dialog for
 * choosing a folder. The page runs web content in a sandbox with no Node; whatever is exposed here is the whole of its
 * power over the user's computer, so each is one function, not a channel to send on or to listen to. The token takes
 * no argument. The folder dialog takes one, where to open (a string; anything else is left out here and checked again
 * in the main process). */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("fluxdm", {
  apiToken: () => ipcRenderer.invoke("fluxdm:api-token"),
  pickFolder: (start) => ipcRenderer.invoke("fluxdm:pick-folder", typeof start === "string" ? start : undefined),
});
