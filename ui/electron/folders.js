/* FluxDM — electron/folders.js
 * Where the folder dialog opens. The page names a folder (a category's, the one downloads go to), written the way the
 * daemon reads it: "~" is the home folder. That folder may not exist yet (a category's folder is made when its first
 * download starts) or any more, so the dialog opens in the nearest folder above it that does. Anything else the page
 * sends (nothing, an object, a relative path, a NUL byte, a megabyte of text) opens the home folder. The page is not
 * told whether a folder exists: it learns only what the user chooses. */
const fs = require("fs");
const path = require("path");

const MOST_CHARS = 4096;

/* The absolute path a folder name stands for, or null when it is not one the page may name. */
function expand(start, home) {
  if (typeof start !== "string" || start === "" || start.length > MOST_CHARS || start.includes("\0")) return null;
  if (start === "~") return home;
  if (start.startsWith("~/")) return path.resolve(home, start.slice(2));
  return path.isAbsolute(start) ? path.resolve(start) : null;
}

/* The folder to open the dialog in. */
async function startingFolder(start, home) {
  let dir = expand(start, home);
  if (dir === null) return home;
  for (;;) {
    try {
      if ((await fs.promises.stat(dir)).isDirectory()) return dir;
    } catch {
      /* not there: look one folder up */
    }
    const parent = path.dirname(dir);
    if (parent === dir) return home;
    dir = parent;
  }
}

module.exports = { expand, startingFolder };
