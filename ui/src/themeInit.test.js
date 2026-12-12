/* public/theme-init.js puts the look on the page before the interface has run, so that a window left on Light does
 * not start with a dark frame. It cannot import the app's own decision, so it repeats it, and this test is what keeps
 * the two the same: every kind of kept value, with the computer set each way, goes through the app's code and through
 * the file, and the look has to agree. The page that loads it is checked too: first, in the head, and as a file,
 * because the packaged page allows no inline script. */
import fs from "fs";
import path from "path";
import { initialSettings } from "./store/settingsSlice";
import { loadSettings } from "./store/persist";
import { lookOf } from "./model/theme";

const KEY = "fluxdm.settings.v1";
const PUBLIC = path.join(__dirname, "..", "public");

/* The file, run as the browser runs it: once, against the page it is in. */
function runTheErrand() {
  jest.isolateModules(() => {
    require("../public/theme-init");
  });
}

/* What the app itself comes to: the settings it would start with, and the look of the computer it is on. */
function appLook(systemIsLight) {
  return lookOf({ ...initialSettings, ...loadSettings() }.theme, systemIsLight);
}

function computerSetTo(look) {
  window.matchMedia = jest.fn(() => ({ matches: look === "light" }));
}

beforeEach(() => {
  document.head.innerHTML = '<meta name="color-scheme" content="dark">';
  document.documentElement.removeAttribute("data-theme");
});
afterEach(() => {
  window.localStorage.clear();
  delete window.matchMedia;
  jest.restoreAllMocks();
  document.head.innerHTML = "";
  document.documentElement.removeAttribute("data-theme");
});

const KEPT = [
  ["nothing kept", undefined],
  ["dark", { theme: "dark" }],
  ["light", { theme: "light" }],
  ["system", { theme: "system" }],
  ["a theme that is no choice", { theme: "pink" }],
  ["a theme of another case", { theme: "Light" }],
  ["an empty theme", { theme: "" }],
  ["no theme beside other settings", { defaultSegments: 4 }],
  ["a null theme", { theme: null }],
  ["a number for a theme", { theme: 1 }],
  ["a boolean for a theme", { theme: true }],
  ["a list for a theme", { theme: ["light"] }],
  ["an object for a theme", { theme: { theme: "light" } }],
  ["a list for the settings", ["light"]],
  ["null for the settings", null],
  ["a number for the settings", 42],
  ["text for the settings", "light"],
];

describe("public/theme-init.js", () => {
  describe.each(["light", "dark"])("on a computer set to %s", (computer) => {
    test.each(KEPT)("agrees with the app for %s", (_name, kept) => {
      computerSetTo(computer);
      if (kept !== undefined) window.localStorage.setItem(KEY, JSON.stringify(kept));
      runTheErrand();
      expect(document.documentElement.getAttribute("data-theme")).toBe(appLook(computer === "light"));
    });
  });

  test.each(["{not json", "", "   "])("agrees with the app for damaged text: %j", (text) => {
    computerSetTo("light");
    window.localStorage.setItem(KEY, text);
    runTheErrand();
    expect(document.documentElement.getAttribute("data-theme")).toBe(appLook(true));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  test("agrees with the app where the browser cannot say what the computer is set to", () => {
    for (const theme of ["dark", "light", "system"]) {
      document.documentElement.removeAttribute("data-theme");
      window.localStorage.setItem(KEY, JSON.stringify({ theme }));
      runTheErrand();
      expect(document.documentElement.getAttribute("data-theme")).toBe(appLook(false));
    }
  });

  test("is dark when the storage cannot be read, as the app is", () => {
    computerSetTo("light");
    jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage is disabled");
    });
    runTheErrand();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(appLook(true)).toBe("dark");
  });

  test("keeps a chosen Light when asking the computer fails, which only Match system asks", () => {
    window.matchMedia = jest.fn(() => {
      throw new Error("no media queries");
    });
    window.localStorage.setItem(KEY, JSON.stringify({ theme: "light" }));
    runTheErrand();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(window.matchMedia).not.toHaveBeenCalled();
  });

  test("asks the computer only for Match system, and for the question the app asks", () => {
    computerSetTo("light");
    window.localStorage.setItem(KEY, JSON.stringify({ theme: "dark" }));
    runTheErrand();
    expect(window.matchMedia).not.toHaveBeenCalled();
    window.localStorage.setItem(KEY, JSON.stringify({ theme: "system" }));
    runTheErrand();
    expect(window.matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: light)");
  });

  test.each(["dark", "light"])("tells the browser the page is %s, for what it draws before the stylesheet", (look) => {
    window.localStorage.setItem(KEY, JSON.stringify({ theme: look }));
    runTheErrand();
    expect(document.querySelector('meta[name="color-scheme"]')).toHaveAttribute("content", look);
  });

  test("does not mind a page without that tag", () => {
    document.head.innerHTML = "";
    window.localStorage.setItem(KEY, JSON.stringify({ theme: "light" }));
    expect(runTheErrand).not.toThrow();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  test("reads the settings from where the app keeps them", () => {
    expect(fs.readFileSync(path.join(PUBLIC, "theme-init.js"), "utf8")).toContain(`"${KEY}"`);
  });
});

describe("public/index.html", () => {
  const html = fs.readFileSync(path.join(PUBLIC, "index.html"), "utf8");
  const head = html.match(/<head>([\s\S]*?)<\/head>/)[1];
  const scripts = (text) => [...text.matchAll(/<script\b[^>]*>/gi)].map((match) => match[0]);

  test("loads theme-init.js from the head, as a script that holds the page back", () => {
    const tags = scripts(head);
    expect(tags).toHaveLength(1);
    expect(tags[0]).toMatch(/\bsrc="%PUBLIC_URL%\/theme-init\.js"/);
    expect(tags[0]).not.toMatch(/\b(?:defer|async)\b|type\s*=\s*["']module/i);
  });

  test("has the tag that file changes before the file runs", () => {
    expect(head.indexOf('<meta name="color-scheme"')).toBeGreaterThan(-1);
    expect(head.indexOf('<meta name="color-scheme"')).toBeLessThan(head.indexOf('src="%PUBLIC_URL%/theme-init.js"'));
  });

  test("has no script written into it, which the packaged page would refuse", () => {
    for (const tag of scripts(html)) expect(tag).toMatch(/\bsrc=/);
    expect(html).not.toMatch(/<script\b(?![^>]*\bsrc=)[^>]*>/i);
  });

  test("has the file it names", () => {
    expect(fs.existsSync(path.join(PUBLIC, "theme-init.js"))).toBe(true);
  });
});
