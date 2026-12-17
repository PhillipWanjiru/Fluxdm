const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const Module = require("module");
const os = require("os");
const path = require("path");
const { standIn } = require("./testing/standIn");

/* main.js is the thin piece that no other test runs: it takes what the environment says, asks Electron whether the
 * app is packaged, and hands both to the shell. It is run here from a copy of electron/ with a built page next to it
 * (where the packaged app looks for one), a stand-in in place of Electron, and NODE_ENV and the process's switches
 * replaced for the moment. */
function runMain(t, { packaged, env = {}, argv = [] }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fluxdm-main-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "electron"));
  fs.mkdirSync(path.join(root, "build"));
  fs.writeFileSync(path.join(root, "build", "index.html"), "<title>FluxDM</title>");
  for (const name of fs.readdirSync(__dirname)) {
    if (name.endsWith(".js") && !name.endsWith(".test.js")) {
      fs.copyFileSync(path.join(__dirname, name), path.join(root, "electron", name));
    }
  }
  const file = path.join(root, "electron", "main.js");

  const fake = standIn({ packaged });
  const realLoad = Module._load;
  const savedNodeEnv = process.env.NODE_ENV;
  const savedArgv = process.argv;
  Module._load = function load(request, ...rest) {
    return request === "electron" ? fake.electron : realLoad.call(this, request, ...rest);
  };
  delete process.env.NODE_ENV;
  Object.assign(process.env, env);
  process.argv = [process.argv[0], file, ...argv];
  try {
    require(file);
  } finally {
    Module._load = realLoad;
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;
    process.argv = savedArgv;
  }
  return new Promise((resolve) => setImmediate(() => resolve(fake)));
}

test("a packaged app that is told NODE_ENV=development still shows its own page, with no developer tools", async (t) => {
  const { windows, seen } = await runMain(t, { packaged: true, env: { NODE_ENV: "development" } });
  assert.equal(windows.length, 1);
  assert.equal(windows[0].url, "app://-/");
  assert.equal(windows[0].options.webPreferences.devTools, false);
  assert.notEqual(seen.applicationMenu, null);
});

test("`electron .` told NODE_ENV=development shows the development server, with Electron's menu and tools", async (t) => {
  const { windows, seen } = await runMain(t, { packaged: false, env: { NODE_ENV: "development" } });
  assert.equal(windows.length, 1);
  assert.equal(windows[0].url, "http://localhost:3000");
  assert.equal(windows[0].options.webPreferences.devTools, true);
  assert.equal(seen.applicationMenu, null);
});

test("the switches the app was started with reach the shell", async (t) => {
  const refused = await runMain(t, { packaged: true, argv: ["--inspect=9229"] });
  assert.equal(refused.windows.length, 0);
  assert.equal(refused.seen.errorBoxes.length, 1);
  const allowed = await runMain(t, { packaged: false, env: { NODE_ENV: "development" }, argv: ["--inspect=9229"] });
  assert.equal(allowed.windows.length, 1);
});
