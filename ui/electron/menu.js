/* FluxDM — electron/menu.js
 * The menu of the packaged app. Electron's default menu has Reload and Toggle Developer Tools in it, with a shortcut
 * for each, and the packaged app has no developer tools at all (docs/AUDIT.md, decision 1). So the menu is written
 * out here, item by item, from the roles the app wants: a role is a ready-made item whose label, shortcut and action
 * come from Electron. The `viewMenu` role is not used for the View menu because it brings Reload, Force Reload and
 * Toggle Developer Tools with it.
 *
 * No Electron in here, so that what the menu holds can be tested (menu.test.js); shell.js builds it and sets it. */

const separator = { type: "separator" };
const roles = (...names) => names.map((name) => (name === null ? separator : { role: name }));

/* The template for Menu.buildFromTemplate. macOS puts the application's own menu first, and that menu has Quit. */
function menuTemplate({ platform = process.platform } = {}) {
  const file = { label: "File", submenu: roles("quit") };
  const rest = [
    { label: "Edit", submenu: roles("undo", "redo", null, "cut", "copy", "paste", "selectAll") },
    { label: "View", submenu: roles("resetZoom", "zoomIn", "zoomOut", null, "togglefullscreen") },
    { label: "Window", submenu: roles("minimize", "close") },
  ];
  return platform === "darwin" ? [{ role: "appMenu" }, ...rest] : [file, ...rest];
}

module.exports = { menuTemplate };
