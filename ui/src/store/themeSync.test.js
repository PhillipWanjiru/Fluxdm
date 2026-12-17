import { makeStore } from "./index";
import { initialSettings, update } from "./settingsSlice";
import { startThemeSync } from "./themeSync";

/* The media query "(prefers-color-scheme: light)" as a test drives it: `set(true)` is the computer going light. */
function fakeQuery(matches = false) {
  const listeners = new Set();
  return {
    matches,
    listeners,
    addEventListener: (type, fn) => type === "change" && listeners.add(fn),
    removeEventListener: (type, fn) => type === "change" && listeners.delete(fn),
    set(next) {
      this.matches = next;
      listeners.forEach((fn) => fn({ matches: next }));
    },
  };
}

const storeWith = (theme) => makeStore({ settings: { ...initialSettings, theme } });
const root = () => document.createElement("html");

describe("startThemeSync", () => {
  test("puts the look on <html> at once, before anything is drawn", () => {
    const html = root();
    startThemeSync(storeWith("light"), { root: html, query: fakeQuery() });
    expect(html.getAttribute("data-theme")).toBe("light");
  });

  test("dark is the default, and what the default settings come to", () => {
    const html = root();
    startThemeSync(makeStore(), { root: html, query: fakeQuery(true) });
    expect(html.getAttribute("data-theme")).toBe("dark");
  });

  test("follows the choice as it is changed in the settings, both ways", () => {
    const html = root();
    const store = storeWith("dark");
    startThemeSync(store, { root: html, query: fakeQuery() });

    store.dispatch(update({ theme: "light" }));
    expect(html.getAttribute("data-theme")).toBe("light");
    store.dispatch(update({ theme: "dark" }));
    expect(html.getAttribute("data-theme")).toBe("dark");
  });

  test.each([
    ["dark", true, "dark"],
    ["dark", false, "dark"],
    ["light", true, "light"],
    ["light", false, "light"],
    ["system", true, "light"],
    ["system", false, "dark"],
  ])("a choice of %s on a computer that prefers light: %s comes to %s", (choice, prefersLight, look) => {
    const html = root();
    startThemeSync(storeWith(choice), { root: html, query: fakeQuery(prefersLight) });
    expect(html.getAttribute("data-theme")).toBe(look);
  });

  test("match system follows the computer while the window is open", () => {
    const html = root();
    const query = fakeQuery(false);
    startThemeSync(storeWith("system"), { root: html, query });
    expect(html.getAttribute("data-theme")).toBe("dark");

    query.set(true);
    expect(html.getAttribute("data-theme")).toBe("light");
    query.set(false);
    expect(html.getAttribute("data-theme")).toBe("dark");
  });

  test("a choice of dark or light does not follow the computer", () => {
    for (const [choice, look] of [["dark", "dark"], ["light", "light"]]) {
      const html = root();
      const query = fakeQuery(choice === "dark");
      startThemeSync(storeWith(choice), { root: html, query });
      query.set(choice !== "dark");
      expect(html.getAttribute("data-theme")).toBe(look);
    }
  });

  test("changing to match system reads the computer as it is then", () => {
    const html = root();
    const query = fakeQuery(true);
    const store = storeWith("dark");
    startThemeSync(store, { root: html, query });
    expect(html.getAttribute("data-theme")).toBe("dark");

    store.dispatch(update({ theme: "system" }));
    expect(html.getAttribute("data-theme")).toBe("light");
  });

  test.each(["pink", "", undefined, null, 3])("a setting of %j, which is no choice, is dark", (theme) => {
    const html = root();
    startThemeSync(storeWith(theme), { root: html, query: fakeQuery(true) });
    expect(html.getAttribute("data-theme")).toBe("dark");
  });

  test("on a browser with no media queries match system is dark, and nothing fails", () => {
    const html = root();
    expect(() => startThemeSync(storeWith("system"), { root: html, query: null })).not.toThrow();
    expect(html.getAttribute("data-theme")).toBe("dark");
  });

  test("writes to the page when the look changes and not otherwise, though the store changes all the time", () => {
    const html = root();
    const write = jest.spyOn(html, "setAttribute");
    const store = storeWith("light");
    startThemeSync(store, { root: html, query: fakeQuery() });
    expect(write).toHaveBeenCalledTimes(1);

    for (let n = 0; n < 20; n++) store.dispatch(update({ defaultSegments: n % 2 ? 4 : 8 }));
    expect(write).toHaveBeenCalledTimes(1);

    store.dispatch(update({ theme: "dark" }));
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith("data-theme", "dark");
  });

  test("listens to the computer once, and stops listening and watching when stopped", () => {
    const html = root();
    const query = fakeQuery(false);
    const store = storeWith("system");
    const stop = startThemeSync(store, { root: html, query });
    expect(query.listeners.size).toBe(1);

    stop();
    expect(query.listeners.size).toBe(0);
    query.set(true);
    store.dispatch(update({ theme: "light" }));
    expect(html.getAttribute("data-theme")).toBe("dark");
  });

  describe("with the page's own defaults", () => {
    const real = window.matchMedia;
    afterEach(() => {
      window.matchMedia = real;
      document.documentElement.removeAttribute("data-theme");
    });

    test("asks the browser for (prefers-color-scheme: light) and sets <html> of the document", () => {
      const query = fakeQuery(true);
      window.matchMedia = jest.fn(() => query);
      startThemeSync(storeWith("system"));
      expect(window.matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: light)");
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    });

    test("is dark on a browser that has no matchMedia (jsdom has none)", () => {
      window.matchMedia = undefined;
      startThemeSync(storeWith("system"));
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    });
  });
});
