/* FluxDM — testing/sources.js
 * The source files of the interface, for the tests that read what is written in them (styles/colours.test.js).
 * Tests, the fakes in testing/ and the set-up file are left out: they are not what ships. Test code only. */
import fs from "fs";
import path from "path";

export const SRC = path.join(__dirname, "..");

const SHIPPED = /\.(?:jsx?|css)$/;
const NOT_SHIPPED = /(?:\.test\.jsx?|^setupTests\.js)$/;

function walk(dir, found) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "testing") walk(full, found);
    } else if (SHIPPED.test(entry.name) && !NOT_SHIPPED.test(entry.name)) {
      found.push(full);
    }
  }
}

/* [{ file: "components/Shared/Modal.jsx", text }], the files in alphabetical order, the paths relative to src with / */
export function listSources() {
  const found = [];
  walk(SRC, found);
  return found
    .map((full) => ({ file: path.relative(SRC, full).split(path.sep).join("/"), text: fs.readFileSync(full, "utf8") }))
    .sort((a, b) => (a.file < b.file ? -1 : 1));
}
