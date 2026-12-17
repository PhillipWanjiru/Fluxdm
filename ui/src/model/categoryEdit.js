/* FluxDM — model/categoryEdit.js
 * What a person can do to the categories: the checks made on what they type before it is sent, the form it is sent
 * in, and what deleting a category does to the downloads that were in it.
 *
 * The checks are the daemon's own (service/CategoryService: cleanName, cleanFolder, cleanExtension), in its order, so
 * that a mistake is shown beside the field instead of coming back as a 400. The daemon stays the authority: these
 * checks only have to be no stricter than it is, so that nothing it would take is refused here. What needs the other
 * categories (a name or an extension that another one has, a second category with no extensions, how many there are)
 * is left to it, because only it knows what the others are now, and what it answers is shown as it is.
 *
 * Java and JavaScript do not agree on everything those checks rest on, and where they differ this errs towards
 * accepting. White space is Java's (strip() is not trim(), see below). What a letter, a digit or a mark is, and what
 * is invisible, is read from the Unicode tables of the browser, which are not the JDK's: so a code point that these
 * tables have no meaning for is not refused here, however the daemon will (a character that only the newer of the two
 * knows must not be turned away by the older). Both were compared for every code point, in every place that the checks
 * look at one; the interface refused nothing that the daemon took. */
import { hasControlChars, utf8Length } from "./destination";

export const MAX_CATEGORIES = 64;
export const MAX_NAME_CHARS = 40;
export const MAX_FOLDER_BYTES = 512; /* the core takes 1023 bytes for the whole path, file name included */
export const MAX_EXTENSIONS = 64;
export const MAX_EXTENSION_CHARS = 24; /* the dot included */

/* What Java's String.strip() takes off the ends: what Character.isWhitespace says is white space, which is the
 * separators except the three no-break spaces, and the controls U+0009 to U+000D and U+001C to U+001F. trim() takes
 * off another set (it leaves U+001C to U+001F and takes the no-break spaces), and a different set could refuse a
 * name that the daemon takes. */
const NO_BREAK = new Set([0xa0, 0x2007, 0x202f]);
const SEPARATOR = /^[\p{Zs}\p{Zl}\p{Zp}]$/u;
const isSpace = (cp) =>
  (cp >= 0x09 && cp <= 0x0d) || (cp >= 0x1c && cp <= 0x1f) || (!NO_BREAK.has(cp) && SEPARATOR.test(String.fromCodePoint(cp)));

export function strip(text) {
  const chars = Array.from(text);
  let start = 0;
  let end = chars.length;
  while (start < end && isSpace(chars[start].codePointAt(0))) start += 1;
  while (end > start && isSpace(chars[end - 1].codePointAt(0))) end -= 1;
  return chars.slice(start, end).join("");
}

/* ── The name ─────────────────────────────────────────────────────────────────────────────────────────────── */

/* What a name cannot hold: control characters, private use, lone surrogates, every space but the ordinary one, and the
 * invisible format characters but the two joiners that some alphabets are written with. (Not the unassigned: see the
 * top.) */
const NOT_IN_A_NAME = /^[\p{Cc}\p{Co}\p{Cs}\p{Zs}\p{Zl}\p{Zp}\p{Cf}]$/u;
const JOINERS = new Set(["\u200c", "\u200d"]);
const allowedInName = (ch) => ch === " " || JOINERS.has(ch) || !NOT_IN_A_NAME.test(ch);

function nameProblem(raw) {
  const chars = Array.from(strip(raw).normalize("NFC").replace(/ {2,}/g, " ")); /* a run of spaces is one */
  if (!chars.every(allowedInName)) {
    return "The name cannot contain control or invisible characters, or any space but the ordinary one.";
  }
  if (chars.length === 0) return "Enter a name for the category.";
  if (chars.length > MAX_NAME_CHARS) return `The name is too long (at most ${MAX_NAME_CHARS} characters).`;
  return null;
}

/* ── The folder ───────────────────────────────────────────────────────────────────────────────────────────── */

function folderProblem(raw) {
  const folder = strip(raw);
  if (folder === "") return null; /* none: the default folder is offered instead */
  if (hasControlChars(folder)) return "The folder cannot contain control characters.";
  if (!(folder === "~" || folder.startsWith("~/") || folder.startsWith("/"))) {
    return "The folder must be an absolute path: start with / or ~/.";
  }
  let end = folder.length;
  while (end > 1 && folder[end - 1] === "/") end -= 1; /* slashes at the end are not kept */
  const kept = folder.slice(0, end);
  if (kept === "/") return "The folder cannot be the root of the disk.";
  if (utf8Length(kept) > MAX_FOLDER_BYTES) return `The folder is too long (at most ${MAX_FOLDER_BYTES} bytes).`;
  return null;
}

/* ── The extensions ───────────────────────────────────────────────────────────────────────────────────────── */

/* What is typed in the field, as the list that is sent: the parts between white space and commas. */
export const splitExtensions = (text) => text.split(/[\s,]+/u).filter((part) => part !== "");

/* One extension in the one form the daemon keeps it in (cleanExtension): lower case, composed, with its dot, so that
 * mp4 and *.mp4 are .mp4. Whether it is a good one is not looked at yet. */
function formOf(text) {
  let ext = text.toLowerCase().normalize("NFC");
  if (ext.startsWith("*.")) ext = ext.slice(1);
  return ext.startsWith(".") ? ext : `.${ext}`;
}

/* Letters, digits, marks and - _ +, with single dots between them, and not ending in a dot. (And what has no meaning
 * yet in these tables: see the top.) */
const IN_AN_EXTENSION = /^[\p{L}\p{Nd}\p{M}\p{Cn}_+-]$/u;
function wellFormed(ext) {
  if (ext.endsWith(".")) return false;
  let afterDot = true; /* the dot that starts it */
  for (const ch of Array.from(ext).slice(1)) {
    if (ch === ".") {
      if (afterDot) return false;
      afterDot = true;
    } else if (IN_AN_EXTENSION.test(ch)) {
      afterDot = false;
    } else {
      return false;
    }
  }
  return true;
}

/* What was typed, to put in a message: cut short, and with no control character in it, as the daemon does. */
const isIsoControl = (cp) => cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f);
function shown(text) {
  const chars = Array.from(text);
  const kept = chars.slice(0, 30).map((ch) => (isIsoControl(ch.codePointAt(0)) ? "?" : ch));
  return `“${kept.join("")}${chars.length > 30 ? "…" : ""}”`;
}

function extensionsProblem(typed) {
  const kept = new Set();
  for (const token of splitExtensions(typed)) {
    const text = strip(token);
    if (text === "") continue; /* nothing is left of it, and the daemon passes over it too */
    const ext = formOf(text);
    if (!wellFormed(ext)) {
      return `The extension ${shown(text)} is not valid: use letters, digits and - _ +, with single dots between them.`;
    }
    if (Array.from(ext).length > MAX_EXTENSION_CHARS) {
      return `The extension ${shown(text)} is too long (at most ${MAX_EXTENSION_CHARS} characters).`;
    }
    kept.add(ext);
  }
  if (kept.size > MAX_EXTENSIONS) return `A category can have at most ${MAX_EXTENSIONS} extensions.`;
  return null;
}

/* ── The whole form ───────────────────────────────────────────────────────────────────────────────────────── */

/* The first thing wrong with what is typed, as { field: "name" | "folder" | "extensions", message }, or null when the
 * daemon should accept it (it can still refuse it for what the other categories are). `extensions` is the text of the
 * field. */
export function validateCategory({ name, folder, extensions }) {
  const problems = [
    ["name", nameProblem(name)],
    ["folder", folderProblem(folder)],
    ["extensions", extensionsProblem(extensions)],
  ];
  const first = problems.find(([, message]) => message !== null);
  return first ? { field: first[0], message: first[1] } : null;
}

/* What is typed, as the body of POST and PUT /api/categories (CategoryDraft). The daemon puts every piece of it in its
 * one form, so it is sent as it was typed, with the extensions split into the list, and a folder with nothing in it
 * as none. */
export const categoryToDaemon = ({ name, folder, extensions }) => ({
  name,
  savePath: strip(folder) === "" ? null : folder,
  extensions: splitExtensions(extensions),
});

/* The form for a category that is there: what would have to be typed to make it. */
export const draftFromCategory = (category) => ({
  name: category.name,
  folder: category.folder === null ? "" : category.folder,
  extensions: category.extensions.join(" "),
});

/* ── Deleting ─────────────────────────────────────────────────────────────────────────────────────────────── */

/* The category that takes over the downloads of the one with this id when it is deleted, or null. A download is not
 * stored with a category (model/categories.js), so those that were in it are in the one with no extensions afterwards,
 * if there is one, and in none if not. When the one that goes is that one, there is no other: the daemon allows only
 * one. */
export const takesOver = (categories, id) => categories.find((c) => c.id !== id && c.extensions.length === 0) || null;
