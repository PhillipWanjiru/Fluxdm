const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const { TOKEN_CHANNEL, FOLDER_CHANNEL } = require("./shell");

/* Runs preload.js against a stand-in for "electron" that records what it exposes and what it sends. */
function runPreload() {
  const exposed = [];
  const invoked = [];
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => exposed.push({ name, api }) },
    ipcRenderer: {
      invoke: async (...args) => {
        invoked.push(args);
        return "the-token";
      },
    },
  };
  const file = require.resolve("./preload");
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === "electron" ? electron : load.call(this, request, ...rest);
  };
  try {
    delete require.cache[file];
    require(file);
  } finally {
    Module._load = load;
    delete require.cache[file];
  }
  return { exposed, invoked };
}

test("the page is given one global, with two functions in it", () => {
  const { exposed } = runPreload();
  assert.equal(exposed.length, 1);
  assert.equal(exposed[0].name, "fluxdm");
  assert.deepEqual(Object.keys(exposed[0].api), ["apiToken", "pickFolder"]);
  assert.equal(typeof exposed[0].api.apiToken, "function");
  assert.equal(typeof exposed[0].api.pickFolder, "function");
});

test("asking for the token is one call on the token channel with nothing in it", async () => {
  const { exposed, invoked } = runPreload();
  assert.equal(await exposed[0].api.apiToken(), "the-token");
  assert.deepEqual(invoked, [[TOKEN_CHANNEL]]);
});

test("what the page passes in is not forwarded: it cannot choose the channel or add to the call", async () => {
  const { exposed, invoked } = runPreload();
  await exposed[0].api.apiToken("fluxdm:something-else", { path: "/etc/shadow" });
  assert.deepEqual(invoked, [[TOKEN_CHANNEL]]);
});

test("asking for a folder is one call on the folder channel, with where to open in it", async () => {
  const { exposed, invoked } = runPreload();
  await exposed[0].api.pickFolder("~/Videos");
  assert.deepEqual(invoked, [[FOLDER_CHANNEL, "~/Videos"]]);
});

test("what the dialog is asked to open in is a string or nothing: anything else is left out", async () => {
  const { exposed, invoked } = runPreload();
  for (const odd of [undefined, null, 42, {}, ["~"], () => "~", Symbol("x")]) await exposed[0].api.pickFolder(odd);
  assert.deepEqual(invoked, Array(7).fill([FOLDER_CHANNEL, undefined]));
});

test("the folder call cannot be made to use another channel or to carry more", async () => {
  const { exposed, invoked } = runPreload();
  await exposed[0].api.pickFolder("~", "fluxdm:api-token", { path: "/etc/shadow" });
  assert.deepEqual(invoked, [[FOLDER_CHANNEL, "~"]]);
});
