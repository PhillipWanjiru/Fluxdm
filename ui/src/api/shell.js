/* FluxDM — api/shell.js
 * What the desktop shell offers the page besides the daemon's token (electron/preload.js, electron/shell.js): the
 * system's dialog for choosing a folder. A page opened in a plain browser, as in development, has no shell and does
 * without it: the folder is typed, and canPickFolder() says there is nothing to ask for. */

const shell = () => (typeof window !== "undefined" && window.fluxdm) || null;

/* Whether there is a folder dialog to ask for. */
export const canPickFolder = () => typeof shell()?.pickFolder === "function";

/* Opens the dialog where `start` is (a folder as the page writes it, "~/Videos" or "/data"; the shell opens the home
 * folder for anything else) and answers the folder the user chose, an absolute path. It answers "" when the user gave
 * up, when there is no shell, and when the shell failed: in each case the field the folder was for stays as it was. */
export async function pickFolder(start) {
  if (!canPickFolder()) return "";
  const from = typeof start === "string" ? start.trim() : "";
  try {
    const chosen = await window.fluxdm.pickFolder(from || undefined);
    return typeof chosen === "string" ? chosen : "";
  } catch {
    return "";
  }
}
