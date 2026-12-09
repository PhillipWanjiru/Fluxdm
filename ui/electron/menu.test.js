const test = require("node:test");
const assert = require("node:assert/strict");
const { menuTemplate } = require("./menu");

/* Everything the packaged app's menu may hold. A role that is not here has to be argued for in this list first. */
const ALLOWED_ROLES = new Set([
  "quit",
  "undo",
  "redo",
  "cut",
  "copy",
  "paste",
  "selectAll",
  "resetZoom",
  "zoomIn",
  "zoomOut",
  "togglefullscreen",
  "minimize",
  "close",
]);
const ALLOWED_MENUS = ["File", "Edit", "View", "Window"];

const items = (template) => template.flatMap((entry) => (entry.submenu ? [entry, ...items(entry.submenu)] : [entry]));

test("the menu holds the roles the app wants and nothing else", () => {
  const template = menuTemplate({ platform: "linux" });
  assert.deepEqual(template.map((menu) => menu.label), ALLOWED_MENUS);
  for (const item of items(template)) {
    const keys = Object.keys(item).sort().join();
    if (item.submenu) {
      assert.equal(keys, "label,submenu", `${item.label} has more than a label and its items`);
    } else if (item.type === "separator") {
      assert.equal(keys, "type");
    } else {
      assert.equal(keys, "role", `${item.role} has more than a role (a label, a shortcut or a click of its own)`);
      assert.ok(ALLOWED_ROLES.has(item.role), `${item.role} is not on the list of roles the app allows`);
    }
  }
});

test("no item reloads the page or opens developer tools, by role or by name", () => {
  for (const platform of ["linux", "win32", "darwin"]) {
    for (const item of items(menuTemplate({ platform }))) {
      assert.doesNotMatch(String(item.role), /^(toggleDevTools|reload|forceReload|viewMenu)$/i, platform);
      assert.doesNotMatch(String(item.label), /developer|devtools|inspect|reload/i, platform);
    }
  }
});

test("the View menu is written out, with zoom and full screen", () => {
  const view = menuTemplate({ platform: "linux" }).find((menu) => menu.label === "View");
  assert.deepEqual(view.submenu.map((item) => item.role ?? item.type), [
    "resetZoom",
    "zoomIn",
    "zoomOut",
    "separator",
    "togglefullscreen",
  ]);
});

test("Edit has what a text field needs, and File has Quit", () => {
  const template = menuTemplate({ platform: "linux" });
  assert.deepEqual(
    template.find((menu) => menu.label === "Edit").submenu.map((item) => item.role ?? item.type),
    ["undo", "redo", "separator", "cut", "copy", "paste", "selectAll"]
  );
  assert.deepEqual(template.find((menu) => menu.label === "File").submenu, [{ role: "quit" }]);
});

test("on macOS the application's own menu comes first, in place of File", () => {
  const template = menuTemplate({ platform: "darwin" });
  assert.deepEqual(template[0], { role: "appMenu" });
  assert.deepEqual(template.slice(1).map((menu) => menu.label), ["Edit", "View", "Window"]);
});

test("the platform is the process's own unless it is given", (t) => {
  const real = Object.getOwnPropertyDescriptor(process, "platform");
  t.after(() => Object.defineProperty(process, "platform", real));
  for (const platform of ["darwin", "linux"]) {
    Object.defineProperty(process, "platform", { ...real, value: platform });
    assert.deepEqual(menuTemplate(), menuTemplate({ platform }), platform);
  }
  assert.notDeepEqual(menuTemplate({ platform: "darwin" }), menuTemplate({ platform: "linux" }));
});
