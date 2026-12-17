/* FluxDM — store/themeSync.js
 * Puts the look the user chose on the page, as data-theme on <html>, which is what styles/tokens.css selects its
 * colours by. "Match system" is not a look of its own: it is the look the computer is set to now, and follows the
 * computer for as long as the window is open. index.js starts it before the first render, so that nothing is drawn
 * in the wrong colours first, and nothing is read from the page itself: the choice is the store's.
 *
 * `query` is the media query "(prefers-color-scheme: light)", or null where the browser has none (jsdom), in
 * which case the computer is taken to be dark. A test gives its own. Returns what stops it. */
import { lookOf } from "../model/theme";

const LIGHT = "(prefers-color-scheme: light)";

const systemQuery = () => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(LIGHT) : null);

export function startThemeSync(store, { root = document.documentElement, query = systemQuery() } = {}) {
  let shown = null;
  const show = () => {
    const look = lookOf(store.getState().settings.theme, query ? query.matches : false);
    if (look === shown) return;
    shown = look;
    root.setAttribute("data-theme", look);
  };

  show();
  const unsubscribe = store.subscribe(show);
  query?.addEventListener("change", show);
  return () => {
    unsubscribe();
    query?.removeEventListener("change", show);
  };
}
