const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { expand, startingFolder } = require("./folders");

function home(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fluxdm-folders-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("~ and ~/… stand for the home folder, and an absolute path for itself", () => {
  assert.equal(expand("~", "/home/me"), "/home/me");
  assert.equal(expand("~/Videos", "/home/me"), "/home/me/Videos");
  assert.equal(expand("~/Videos/", "/home/me"), "/home/me/Videos");
  assert.equal(expand("/srv/media", "/home/me"), "/srv/media");
  assert.equal(expand("/srv//media/../tv", "/home/me"), "/srv/tv");
});

test("what is not a folder name the page may use is nothing", () => {
  for (const odd of [undefined, null, 7, {}, [], "", "Videos", "./Videos", "../x", "~me/x", "~Videos", "/a\0b", "/" + "x".repeat(4096)]) {
    assert.equal(expand(odd, "/home/me"), null, String(odd).slice(0, 30));
  }
  assert.equal(expand("/" + "x".repeat(4095), "/home/me"), "/" + "x".repeat(4095), "4,096 characters, as many as Linux allows in a path, are allowed");
});

test("a folder that is there is where the dialog opens", async (t) => {
  const base = home(t);
  fs.mkdirSync(path.join(base, "Videos"));
  assert.equal(await startingFolder("~/Videos", base), path.join(base, "Videos"));
  assert.equal(await startingFolder("~", base), base);
});

test("one that is not there is replaced by the nearest one above it that is", async (t) => {
  const base = home(t);
  fs.mkdirSync(path.join(base, "Videos", "Movies"), { recursive: true });
  assert.equal(await startingFolder("~/Videos/Movies/2026/Q4", base), path.join(base, "Videos", "Movies"));
  assert.equal(await startingFolder("~/Music/Albums", base), base);
});

test("a file is not a folder: the dialog opens in the one that holds it", async (t) => {
  const base = home(t);
  fs.writeFileSync(path.join(base, "notes.txt"), "x");
  assert.equal(await startingFolder("~/notes.txt", base), base);
});

test("a path nothing of which exists opens the home folder, and so does anything that is not a path", async (t) => {
  const base = home(t);
  assert.equal(await startingFolder("/definitely/not/here/at/all", base), "/");
  for (const odd of [undefined, "", "relative", "a\0b", 12]) assert.equal(await startingFolder(odd, base), base);
});

test("when not even the top of the file system can be read, the dialog opens in the home folder, not in a loop", async (t) => {
  const asked = [];
  t.mock.method(fs.promises, "stat", async (dir) => {
    asked.push(dir);
    if (asked.length > 50) return { isDirectory: () => true }; /* the climb has not stopped: a wrong answer, not a hang */
    throw Object.assign(new Error(`EACCES: permission denied, stat '${dir}'`), { code: "EACCES" });
  });
  assert.equal(await startingFolder("/srv/media/tv", "/home/me"), "/home/me");
  assert.deepEqual(asked, ["/srv/media/tv", "/srv/media", "/srv", "/"], "each folder above it was looked at once, to the top");
});
