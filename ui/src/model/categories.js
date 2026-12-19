/* FluxDM — model/categories.js
 * What the UI knows about the categories, and the rule that puts a download in one.
 *
 * A download is not stored with a category: its file name decides, so changing the categories sorts the downloads
 * there already are, and nothing is migrated. The daemon keeps the list and the rules for what a category may hold
 * (service/CategoryService); this file keeps the sorting, which is the same wherever it is needed:
 *
 *   - the longest extension that ends the name wins: a.tar.gz is .tar.gz's, not .gz's
 *   - the letters do not matter (A.MP4 is .mp4), and neither does how an accent was typed
 *   - a name that is only an extension (.mp4) is a hidden file and has none
 *   - a file that fits no extension goes to the category with no extensions, if there is one, and to none otherwise
 *
 * folderFor is the same rule seen from the new-download dialog: the folder that a name is offered, and whose it is.
 *
 * A category is { id, name, folder, extensions }: the folder is null when it has none (the daemon calls it savePath),
 * and the extensions are in the daemon's one form, lower case with their dot. */

const text = (value) => (typeof value === "string" ? value : "");

/* One category of GET /api/categories (api/CategoryController) as the UI model. */
export function categoryFromDaemon(json) {
  const c = json || {};
  const folder = text(c.savePath);
  return {
    id: Number(c.id),
    name: text(c.name),
    folder: folder === "" ? null : folder,
    extensions: Array.isArray(c.extensions) ? c.extensions.filter((e) => typeof e === "string" && e !== "") : [],
  };
}

/* An extension in the form it is compared in: the daemon's own form is lower case with a dot, and this reads a
 * row that somebody wrote by hand the same way. */
const keyOf = (extension) => {
  const lower = extension.normalize("NFC").toLowerCase();
  return lower.startsWith(".") ? lower : `.${lower}`;
};

/* The function that says which category a file name is in (the category, or null), for these categories. Made once
 * for a list of names, because it looks every extension up in a table: the work is the dots in the name, not the
 * categories there are. */
export function categoryFinder(categories) {
  /* A Map, not an object: a name is whatever the server chose, and an object answers "constructor" and "__proto__". */
  const byExtension = new Map();
  let catchAll = null;
  let longest = 0;
  for (const category of categories) {
    if (category.extensions.length === 0) {
      catchAll = catchAll || category; /* the first, as the daemon names the first holder of what is shared */
      continue;
    }
    for (const extension of category.extensions) {
      const key = keyOf(extension);
      if (!byExtension.has(key)) byExtension.set(key, category);
      longest = Math.max(longest, key.length);
    }
  }

  return function find(name) {
    const lower = String(name).normalize("NFC").toLowerCase();
    /* From the first dot to the last, which is the longest candidate first. A dot at the start does not begin one:
       that is a hidden file, not an extension. */
    for (let dot = lower.indexOf(".", 1); dot !== -1; dot = lower.indexOf(".", dot + 1)) {
      if (lower.length - dot > longest) continue;
      const found = byExtension.get(lower.slice(dot));
      if (found) return found;
    }
    return catchAll;
  };
}

/* How many of the downloads are in each category: [{ category, count }] in the order of the categories, with 0 for a
 * category that has none. A download that is in no category is counted nowhere. */
export function countByCategory(downloads, categories) {
  const find = categoryFinder(categories);
  const counts = new Map(categories.map((category) => [category, 0]));
  for (const download of downloads) {
    const category = find(download.name);
    if (category) counts.set(category, counts.get(category) + 1);
  }
  return categories.map((category) => ({ category, count: counts.get(category) }));
}

/* Whether a download is in the category with this id, as a function for filter(). */
export function inCategory(categories, id) {
  const find = categoryFinder(categories);
  return (download) => {
    const category = find(download.name);
    return category !== null && category.id === id;
  };
}

/* Where a download with this file name is offered to go: the folder of the category its name puts it in, or `fallback`
 * (the default folder from the settings) when there is none: the name is empty, no category takes it, or the category
 * has no folder. `find` is categoryFinder(categories). `category` is the one the folder is from, or null when it is the
 * fallback, so that the dialog can say where the folder comes from. */
export function folderFor(find, fileName, fallback) {
  const category = fileName === "" ? null : find(fileName);
  return category !== null && category.folder !== null ? { folder: category.folder, category } : { folder: fallback, category: null };
}
