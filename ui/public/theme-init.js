/* FluxDM — public/theme-init.js
 * Puts the look the user chose on the page before the page is first drawn. The interface is a script that runs once
 * the page has been read, and until it runs the page is dark: for a window that was left on Light that is a dark
 * frame at every start. index.html loads this file from the head, as a plain script that holds the page back for the
 * few lines it runs, and it does what store/themeSync.js does at its start: data-theme on <html>, from the choice
 * kept in localStorage (store/persist.js) and, for "system", from the computer. store/themeSync.js goes on from
 * there, and follows the settings and the computer for as long as the window is open.
 *
 * It cannot import anything, so it repeats the decision of model/theme.js: a kept "light", or a kept "system" on a
 * computer set to light, is light, and everything else is dark: nothing kept, damaged text, storage that fails, a
 * value that is no choice. src/themeInit.test.js runs this file against the app's own code for each of those and
 * fails when they differ.
 *
 * It is a file of its own, not a script in index.html, because the packaged page's Content-Security-Policy allows
 * no inline script (electron/security.js). */
(function () {
  var look = "dark";
  try {
    var kept = JSON.parse(window.localStorage.getItem("fluxdm.settings.v1") || "{}");
    var theme = kept && typeof kept === "object" ? kept.theme : undefined;
    if (theme === "light") {
      look = "light";
    } else if (theme === "system" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: light)").matches) {
      look = "light";
    }
  } catch (error) {
    /* storage that cannot be read is no choice: the page stays dark */
  }
  document.documentElement.setAttribute("data-theme", look);
  /* what the browser draws before the stylesheet has loaded, and its own parts, follow the look as well */
  var scheme = document.querySelector('meta[name="color-scheme"]');
  if (scheme) scheme.setAttribute("content", look);
})();
