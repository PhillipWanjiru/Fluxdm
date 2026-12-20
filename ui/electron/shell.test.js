const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { startShell, TOKEN_CHANNEL, FOLDER_CHANNEL } = require("./shell");
const { menuTemplate } = require("./menu");
const { contentSecurityPolicy } = require("./security");
const { standIn } = require("./testing/standIn");

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function start(t, { dev = false, built = true, token = " s3cret\n", lock = true, platform = "linux", argv = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fluxdm-shell-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const buildDir = path.join(dir, "build");
  fs.mkdirSync(buildDir);
  if (built) fs.writeFileSync(path.join(buildDir, "index.html"), "<title>FluxDM</title>");
  const tokenFile = path.join(dir, "api-token");
  if (token !== null) fs.writeFileSync(tokenFile, token);
  const home = path.join(dir, "home");
  fs.mkdirSync(home);

  const fake = standIn({ lock, home });
  startShell({ electron: fake.electron, dev, buildDir, tokenFile, preload: "/app/preload.js", platform, argv });
  await settle();
  return { ...fake, buildDir, tokenFile, home };
}

/* An Electron navigation event, and whether the listener refused it. */
function navigate(listener, url, { shape = "event.url" } = {}) {
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  if (shape === "event.url") event.url = url;
  listener(event, url);
  return event.prevented;
}

const fromPage = (url, parent = null) => ({ senderFrame: { url, parent } });

test("the app:// scheme is registered as standard and secure, before the app is ready", async (t) => {
  const { seen } = await start(t);
  assert.deepEqual(seen.privileged, [{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
  assert.ok(seen.calls.indexOf("privileged") < seen.calls.indexOf("whenReady"));
});

test("one window opens on the packaged page", async (t) => {
  const { windows } = await start(t);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].url, "app://-/");
});

test("in development the window shows the development server", async (t) => {
  const { windows } = await start(t, { dev: true, built: false });
  assert.equal(windows.length, 1);
  assert.equal(windows[0].url, "http://localhost:3000");
});

test("the page runs sandboxed, without Node, with the one-function preload", async (t) => {
  const { windows } = await start(t);
  assert.deepEqual(windows[0].options.webPreferences, {
    preload: "/app/preload.js",
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    devTools: false,
  });
});

test("without a build there is a message saying what to do, not a window that says Not found", async (t) => {
  const { windows, seen } = await start(t, { built: false });
  assert.equal(windows.length, 0);
  assert.equal(seen.errorBoxes.length, 1);
  assert.match(seen.errorBoxes[0].text, /npm run build/);
  assert.equal(seen.quits, 1);
});

test("a second copy quits and leaves the first one alone", async (t) => {
  const { windows, seen } = await start(t, { lock: false });
  assert.equal(seen.quits, 1);
  assert.equal(windows.length, 0);
  assert.equal(seen.calls.includes("whenReady"), false);
  assert.equal(seen.ipc.size, 0);
});

test("the first copy raises its window when a second one is started", async (t) => {
  const { windows, seen } = await start(t);
  windows[0].minimized = true;
  seen.appEvents.get("second-instance")();
  assert.equal(windows[0].restored, 1);
  assert.equal(windows[0].focused, 1);
  windows[0].minimized = false;
  seen.appEvents.get("second-instance")();
  assert.equal(windows[0].restored, 1);
  assert.equal(windows[0].focused, 2);
});

test("a second copy finding no window does nothing", async (t) => {
  const { windows, seen } = await start(t);
  windows.length = 0;
  assert.doesNotThrow(() => seen.appEvents.get("second-instance")());
});

test("the page cannot be navigated or redirected to anywhere but itself", async (t) => {
  const { windows } = await start(t);
  const { listeners } = windows[0];
  for (const name of ["will-navigate", "will-redirect"]) {
    assert.equal(navigate(listeners.get(name), "app://-/index.html"), false, name);
    // eslint-disable-next-line no-script-url -- a javascript: address is exactly what must not be followed
    for (const url of ["https://example.com/", "http://localhost:3000/", "file:///etc/passwd", "app://evil/", "javascript:alert(1)"]) {
      assert.equal(navigate(listeners.get(name), url), true, `${name} ${url}`);
    }
  }
});

test("the address is read from the event, or from the argument older Electron passes", async (t) => {
  const { windows } = await start(t);
  const listener = windows[0].listeners.get("will-navigate");
  assert.equal(navigate(listener, "https://example.com/", { shape: "argument" }), true);
  assert.equal(navigate(listener, "app://-/", { shape: "argument" }), false);
});

test("in development the development server may be navigated to, and in the package it may not", async (t) => {
  const dev = await start(t, { dev: true, built: false });
  assert.equal(navigate(dev.windows[0].listeners.get("will-navigate"), "http://localhost:3000/x"), false);
  assert.equal(navigate(dev.windows[0].listeners.get("will-navigate"), "http://localhost:3001/"), true);
  const packaged = await start(t);
  assert.equal(navigate(packaged.windows[0].listeners.get("will-navigate"), "http://localhost:3000/x"), true);
});

test("the page cannot open windows or attach webviews", async (t) => {
  const { windows } = await start(t);
  assert.deepEqual(windows[0].openHandler({ url: "https://example.com/" }), { action: "deny" });
  assert.deepEqual(windows[0].openHandler({ url: "app://-/" }), { action: "deny" });
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  windows[0].listeners.get("will-attach-webview")(event, {}, {});
  assert.equal(event.prevented, true);
});

test("no permission is granted or reported as granted", async (t) => {
  const { seen } = await start(t);
  for (const permission of ["media", "geolocation", "notifications", "clipboard-read", "openExternal"]) {
    const answers = [];
    seen.permissionRequest({}, permission, (granted) => answers.push(granted));
    assert.deepEqual(answers, [false], permission);
    assert.equal(seen.permissionCheck({}, permission, "app://-"), false, permission);
  }
});

test("the page is told the token, trimmed", async (t) => {
  const { seen } = await start(t);
  assert.equal(await seen.ipc.get(TOKEN_CHANNEL)(fromPage("app://-/index.html")), "s3cret");
});

test("the token is not told to a frame inside the page, to a page that is not the app's, or to nobody", async (t) => {
  const { seen } = await start(t);
  const ask = seen.ipc.get(TOKEN_CHANNEL);
  assert.equal(await ask(fromPage("app://-/index.html", { url: "app://-/index.html" })), "");
  assert.equal(await ask(fromPage("https://example.com/")), "");
  assert.equal(await ask(fromPage("http://localhost:3000/")), "");
  assert.equal(await ask(fromPage("file:///tmp/evil.html")), "");
  assert.equal(await ask(fromPage("")), "");
  assert.equal(await ask({ senderFrame: null }), "");
  assert.equal(await ask({}), "");
});

/* The folder dialog, asked by the page in the first window. */
const askFolder = ({ seen, windows }, start, frame = fromPage("app://-/index.html")) =>
  seen.ipc.get(FOLDER_CHANNEL)({ ...frame, sender: windows[0].webContents }, start);

test("the page can ask for the folder dialog, which opens on its window and answers with the folder chosen", async (t) => {
  const shell = await start(t);
  shell.seen.openDialog = async () => ({ canceled: false, filePaths: ["/data/Movies"] });
  assert.equal(await askFolder(shell, "~"), "/data/Movies");
  assert.equal(shell.seen.openDialogs.length, 1);
  const [parent, options] = shell.seen.openDialogs[0];
  assert.equal(parent, shell.windows[0]);
  assert.equal(options.title, "Choose a folder");
  assert.equal(options.buttonLabel, "Choose");
  assert.deepEqual(options.properties, ["openDirectory", "createDirectory"]);
});

test("the dialog opens where the page said, or in the nearest folder above it that exists", async (t) => {
  const shell = await start(t);
  fs.mkdirSync(path.join(shell.home, "Videos"));
  const opened = async (start) => {
    shell.seen.openDialogs.length = 0;
    await askFolder(shell, start);
    return shell.seen.openDialogs[0][1].defaultPath;
  };
  assert.equal(await opened("~/Videos"), path.join(shell.home, "Videos"));
  assert.equal(await opened("~/Videos/Movies/2026"), path.join(shell.home, "Videos"));
  assert.equal(await opened("~/Music"), shell.home);
  assert.equal(await opened("~"), shell.home);
  assert.equal(await opened(path.join(shell.home, "Videos")), path.join(shell.home, "Videos"));
});

test("anything else the page sends opens the home folder", async (t) => {
  const shell = await start(t);
  for (const odd of [undefined, null, 42, {}, ["~"], "", "relative/path", "a\0b", "~someone/x", "x".repeat(5000)]) {
    shell.seen.openDialogs.length = 0;
    await askFolder(shell, odd);
    assert.equal(shell.seen.openDialogs[0][1].defaultPath, shell.home, JSON.stringify(odd)?.slice(0, 40));
  }
});

test("giving up is an empty answer, however the dialog says it", async (t) => {
  const shell = await start(t);
  shell.seen.openDialog = async () => ({ canceled: true, filePaths: ["/data/Movies"] });
  assert.equal(await askFolder(shell, "~"), "");
  shell.seen.openDialog = async () => ({ canceled: false, filePaths: [] });
  assert.equal(await askFolder(shell, "~"), "");
  shell.seen.openDialog = async () => ({ canceled: false });
  assert.equal(await askFolder(shell, "~"), "");
  shell.seen.openDialog = async () => ({ canceled: false, filePaths: [42] });
  assert.equal(await askFolder(shell, "~"), "");
});

test("the folder chosen comes back as it is: a name may end with a space or a line break", async (t) => {
  const shell = await start(t);
  for (const chosen of ["/data/Movies ", "/data/Movies\n", "/data/Movies\t"]) {
    shell.seen.openDialog = async () => ({ canceled: false, filePaths: [chosen] });
    assert.equal(await askFolder(shell, "~"), chosen, JSON.stringify(chosen));
  }
});

test("a dialog that fails is an empty answer, and the next request still works", async (t) => {
  const shell = await start(t);
  shell.seen.openDialog = async () => {
    throw new Error("no display");
  };
  assert.equal(await askFolder(shell, "~"), "");
  shell.seen.openDialog = async () => ({ canceled: false, filePaths: ["/data"] });
  assert.equal(await askFolder(shell, "~"), "/data");
});

test("one dialog at a time: a second request while one is open is answered empty and opens nothing", async (t) => {
  const shell = await start(t);
  let choose;
  let opened;
  const isOpen = new Promise((resolve) => (opened = resolve));
  shell.seen.openDialog = () =>
    new Promise((resolve) => {
      choose = resolve;
      opened();
    });
  const first = askFolder(shell, "~");
  assert.equal(await askFolder(shell, "~"), "", "asked at once, before the first dialog has even opened");
  await isOpen;
  assert.equal(await askFolder(shell, "~"), "", "asked while the first dialog is open");
  assert.equal(shell.seen.openDialogs.length, 1);
  choose({ canceled: false, filePaths: ["/data/First"] });
  assert.equal(await first, "/data/First");
  shell.seen.openDialog = async () => ({ canceled: false, filePaths: ["/data/Second"] });
  assert.equal(await askFolder(shell, "~"), "/data/Second", "and when it is closed, the next can open");
  assert.equal(shell.seen.openDialogs.length, 2);
});

test("the folder dialog is not opened for a frame inside the page, for a page that is not the app's, or for nobody", async (t) => {
  const shell = await start(t);
  shell.seen.openDialog = async () => ({ canceled: false, filePaths: ["/data"] });
  const ask = (frame) => shell.seen.ipc.get(FOLDER_CHANNEL)(frame, "~");
  assert.equal(await ask(fromPage("app://-/index.html", { url: "app://-/index.html" })), "");
  assert.equal(await ask(fromPage("https://example.com/")), "");
  assert.equal(await ask(fromPage("http://localhost:3000/")), "");
  assert.equal(await ask(fromPage("file:///tmp/evil.html")), "");
  assert.equal(await ask(fromPage("")), "");
  assert.equal(await ask({ senderFrame: null }), "");
  assert.equal(await ask({}), "");
  assert.equal(shell.seen.openDialogs.length, 0);
});

test("in development the development server's page may ask for the folder dialog, and no other local page", async (t) => {
  const shell = await start(t, { dev: true, built: false });
  shell.seen.openDialog = async () => ({ canceled: false, filePaths: ["/data"] });
  assert.equal(await askFolder(shell, "~", fromPage("http://localhost:3000/")), "/data");
  assert.equal(await askFolder(shell, "~", fromPage("http://localhost:3001/")), "");
});

test("with no window to belong to, the dialog is still shown", async (t) => {
  const shell = await start(t);
  shell.seen.openDialog = async () => ({ canceled: false, filePaths: ["/data"] });
  const answer = await shell.seen.ipc.get(FOLDER_CHANNEL)({ ...fromPage("app://-/"), sender: {} }, "~");
  assert.equal(answer, "/data");
  assert.equal(shell.seen.openDialogs[0].length, 1);
});

test("in development the development server's page is told the token too", async (t) => {
  const { seen } = await start(t, { dev: true, built: false });
  assert.equal(await seen.ipc.get(TOKEN_CHANNEL)(fromPage("http://localhost:3000/")), "s3cret");
  assert.equal(await seen.ipc.get(TOKEN_CHANNEL)(fromPage("http://localhost:3001/")), "");
});

test("a token the daemon has not written yet is an empty answer, not an error", async (t) => {
  const { seen } = await start(t, { token: null });
  assert.equal(await seen.ipc.get(TOKEN_CHANNEL)(fromPage("app://-/")), "");
});

test("the token is read afresh each time, so a daemon that starts later is found", async (t) => {
  const { seen, tokenFile } = await start(t, { token: null });
  const ask = () => seen.ipc.get(TOKEN_CHANNEL)(fromPage("app://-/"));
  assert.equal(await ask(), "");
  fs.writeFileSync(tokenFile, "late\n");
  assert.equal(await ask(), "late");
});

test("app:// requests are answered from the build, with the policy", async (t) => {
  const { seen } = await start(t);
  assert.equal(seen.protocolHandler.scheme, "app");
  const response = await seen.protocolHandler.handler({ url: "app://-/", method: "GET" });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "<title>FluxDM</title>");
  assert.equal(response.headers.get("content-security-policy"), contentSecurityPolicy());
  assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
});

test("app:// requests for anything outside the build, or by any other method, are refused", async (t) => {
  const { seen } = await start(t);
  const handle = seen.protocolHandler.handler;
  assert.equal((await handle({ url: "app://-/..%2f..%2fetc/passwd", method: "GET" })).status, 404);
  assert.equal((await handle({ url: "app://-/missing.js", method: "GET" })).status, 404);
  assert.equal((await handle({ url: "app://-/", method: "POST" })).status, 405);
});

test("closing the last window quits, except where apps are expected to stay open", async (t) => {
  const linux = await start(t);
  linux.seen.appEvents.get("window-all-closed")();
  assert.equal(linux.seen.quits, 1);
  const mac = await start(t, { platform: "darwin" });
  mac.seen.appEvents.get("window-all-closed")();
  assert.equal(mac.seen.quits, 0);
});

test("clicking the app's icon with no window open opens one", async (t) => {
  const { windows, seen } = await start(t);
  seen.appEvents.get("activate")();
  assert.equal(windows.length, 1);
  windows.length = 0;
  seen.appEvents.get("activate")();
  assert.equal(windows.length, 1);
});

test("only a development run has developer tools in its window", async (t) => {
  const packaged = await start(t);
  assert.equal(packaged.windows[0].options.webPreferences.devTools, false);
  const dev = await start(t, { dev: true, built: false });
  assert.equal(dev.windows[0].options.webPreferences.devTools, true);
});

test("developer tools that open in spite of that are closed again, in the package", async (t) => {
  const packaged = await start(t);
  packaged.windows[0].listeners.get("devtools-opened")();
  assert.equal(packaged.windows[0].devToolsClosed, 1);
  const dev = await start(t, { dev: true, built: false });
  dev.windows[0].listeners.get("devtools-opened")();
  assert.equal(dev.windows[0].devToolsClosed, 0);
});

test("the packaged app sets the menu it was given, before its window opens", async (t) => {
  const { seen } = await start(t);
  assert.deepEqual(seen.applicationMenu, { template: menuTemplate({ platform: "linux" }) });
  assert.ok(seen.calls.indexOf("menu") < seen.calls.indexOf("window"));
  const mac = await start(t, { platform: "darwin" });
  assert.deepEqual(mac.seen.applicationMenu, { template: menuTemplate({ platform: "darwin" }) });
});

test("a development run keeps Electron's own menu", async (t) => {
  const { seen, windows } = await start(t, { dev: true, built: false });
  assert.equal(seen.applicationMenu, null);
  assert.equal(seen.calls.includes("menu"), false);
  assert.equal(windows.length, 1);
});

test("a packaged app started with a debugger says so and quits before it sets anything up", async (t) => {
  for (const flag of ["--inspect", "--inspect-brk=0.0.0.0:9229", "--remote-debugging-port=9222", "-remote-debugging-pipe"]) {
    const { seen, windows } = await start(t, { argv: ["--no-sandbox", flag] });
    assert.equal(seen.errorBoxes.length, 1, flag);
    assert.match(seen.errorBoxes[0].text, /no developer tools/, flag);
    assert.ok(seen.errorBoxes[0].text.includes(flag.split("=")[0]), flag);
    assert.equal(seen.quits, 1, flag);
    assert.deepEqual(seen.calls, [], `${flag} set something up`);
    assert.equal(seen.ipc.size, 0, flag);
    assert.equal(windows.length, 0, flag);
  }
});

test("the box names every debugger switch it was started with", async (t) => {
  const { seen } = await start(t, { argv: ["--inspect=9229", "--remote-debugging-port=9222"] });
  assert.match(seen.errorBoxes[0].text, /--inspect and --remote-debugging-port/);
});

test("other switches do not stop the packaged app", async (t) => {
  const { seen, windows } = await start(t, { argv: ["--no-sandbox", "--disable-gpu", "--enable-features=Foo"] });
  assert.equal(seen.errorBoxes.length, 0);
  assert.equal(seen.quits, 0);
  assert.equal(windows.length, 1);
});

test("a development run may be started with a debugger", async (t) => {
  const { seen, windows } = await start(t, { dev: true, built: false, argv: ["--inspect=9229", "--remote-debugging-port=9222"] });
  assert.equal(seen.errorBoxes.length, 0);
  assert.equal(windows.length, 1);
});
