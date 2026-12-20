/* FluxDM — electron/shell.js
 * The desktop shell: one window that shows the built page, and the two things the page cannot do for itself: read
 * the daemon's API token from the user's disk, and show the system's dialog for choosing a folder (SECURITY.md).
 *
 * The page is web content and is treated as such. It runs in a sandbox with no Node. It is served from app://-/ with
 * a Content-Security-Policy instead of being opened from a file (a file page sends "Origin: null", which the daemon
 * refuses). It cannot navigate away, open windows or webviews, or be granted a permission, and only the page itself,
 * not a frame inside it, can ask for either. The packaged app has no developer tools: its window is built without
 * them, its menu has no entry for them, and a debugger asked for on the command line is refused (docs/AUDIT.md, H4).
 *
 * Electron is passed in, so that all of this can be run against a stand-in (shell.test.js); main.js passes the real
 * one. The rules themselves are in security.js and appProtocol.js. */
const fs = require("fs");
const path = require("path");
const { APP_ORIGIN, APP_SCHEME, DEV_ORIGIN } = require("./config");
const { respond } = require("./appProtocol");
const { menuTemplate } = require("./menu");
const { debuggingFlags, isTrustedUrl } = require("./security");
const { startingFolder } = require("./folders");

const TOKEN_CHANNEL = "fluxdm:api-token";
const FOLDER_CHANNEL = "fluxdm:pick-folder";

function startShell({
  electron,
  dev,
  buildDir,
  tokenFile,
  preload,
  platform = process.platform,
  argv = process.argv.slice(1),
}) {
  const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session } = electron;
  const trusted = (url) => isTrustedUrl(url, { dev });

  /* A debugger on the command line would give whoever started the app the page, the developer tools and the token.
   * Refused before anything else is set up. What this cannot do is close a port that Chromium has already opened: a
   * remote-debugging switch may have it open by now, and if it has, it stays open until the process exits, which is
   * after the box below is dismissed (it blocks). Whoever can start FluxDM with a switch can read the token file as
   * the same user, so that costs nothing that was not already theirs. Node's inspector and NODE_OPTIONS are closed
   * for good by Electron's fuses, which a packaged binary has to have set: docs/AUDIT.md, H4. */
  const debuggers = dev ? [] : debuggingFlags(argv);
  if (debuggers.length > 0) {
    dialog.showErrorBox(
      "FluxDM",
      `FluxDM was started with ${debuggers.join(" and ")}, which opens a debugger on the app.\n\n` +
        "The packaged app has no developer tools and refuses to run with one, because a debugger would give whoever " +
        "started it the page and the daemon's API token.\n\nStart FluxDM again without it."
    );
    app.quit();
    return;
  }

  /* Before the app is ready, or Electron refuses. standard: the scheme has a host and an origin, app://-, which the
   * daemon's Origin check names; secure: the page is a secure context; supportFetchAPI: it may call fetch(). */
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);

  if (!app.requestSingleInstanceLock()) {
    app.quit(); /* FluxDM is already open; that one raises its window when it hears of this one */
    return;
  }

  /* The daemon's API token. An empty answer means the daemon has not created the file yet, or that the asker is not
   * the app's own page: the page asks again after its next 401. */
  ipcMain.handle(TOKEN_CHANNEL, async (event) => {
    const frame = event.senderFrame;
    if (!frame || frame.parent || !trusted(frame.url)) return "";
    try {
      return (await fs.promises.readFile(tokenFile, "utf8")).trim();
    } catch {
      return "";
    }
  });

  /* The folder dialog. The page asks, the user chooses in the system's own dialog (which belongs to the window and
   * cannot be drawn by the page), and the page is told the path that was chosen, or "" if the user gave up. What the
   * page may pass is only where to open (folders.js); it cannot read the folder or learn anything else about the disk.
   * Asked only by the page itself, as for the token, and one dialog at a time: a second request while one is open is
   * answered "" and does not open another. */
  let choosing = false;
  ipcMain.handle(FOLDER_CHANNEL, async (event, start) => {
    const frame = event.senderFrame;
    if (!frame || frame.parent || !trusted(frame.url) || choosing) return "";
    choosing = true;
    try {
      const options = {
        title: "Choose a folder",
        buttonLabel: "Choose",
        defaultPath: await startingFolder(start, app.getPath("home")),
        properties: ["openDirectory", "createDirectory"],
      };
      const parent = BrowserWindow.fromWebContents(event.sender);
      const { canceled, filePaths } = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
      const [chosen] = filePaths;
      return !canceled && typeof chosen === "string" ? chosen : "";
    } catch {
      return "";
    } finally {
      choosing = false;
    }
  });

  const createWindow = () => {
    if (!dev && !fs.existsSync(path.join(buildDir, "index.html"))) {
      dialog.showErrorBox("FluxDM", "The interface has not been built yet.\n\nRun “npm run build” in the ui folder, then start FluxDM again.");
      app.quit();
      return;
    }

    const win = new BrowserWindow({
      width: 1200,
      height: 800,
      backgroundColor: "#0a0a0a",
      webPreferences: {
        preload,
        contextIsolation: true, /* the page cannot reach into the preload's world */
        nodeIntegration: false, /* no require() in the page */
        sandbox: true, /* the renderer is confined; the preload gets only Electron's small allowed set */
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        devTools: dev, /* only a development run has them: no menu entry, shortcut or call opens them otherwise */
      },
    });

    const contents = win.webContents;
    /* (event.url is the current way to read it; the second argument is the one Electron 29 still passes.) */
    const stay = (event, url) => {
      if (!trusted(event.url ?? url)) event.preventDefault();
    };
    contents.on("will-navigate", stay);
    contents.on("will-redirect", stay);
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" })); /* nothing in the page opens a window */
    /* If they open in spite of devTools: false (a bug in Electron, say), they are closed again. */
    contents.on("devtools-opened", () => {
      if (!dev) contents.closeDevTools();
    });

    win.loadURL(dev ? DEV_ORIGIN : `${APP_ORIGIN}/`);
  };

  app.on("second-instance", () => {
    const [win] = BrowserWindow.getAllWindows();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on("window-all-closed", () => {
    if (platform !== "darwin") app.quit();
  });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  app.whenReady().then(() => {
    /* The packaged app has a menu of its own, without Reload or Toggle Developer Tools (menu.js); `electron .` keeps
     * Electron's, which a development run wants. */
    if (!dev) Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate({ platform })));
    const ses = session.defaultSession;
    ses.protocol.handle(APP_SCHEME, async (request) => {
      const { status, headers, body } = await respond(buildDir, request);
      return new Response(body, { status, headers });
    });
    /* No permission is asked for yet (camera, location, notifications, clipboard…). When a feature needs one, allow
     * it here by name, for the app's own page only. */
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    createWindow();
  });
}

module.exports = { startShell, TOKEN_CHANNEL, FOLDER_CHANNEL };
