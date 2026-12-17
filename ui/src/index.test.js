/* The entry point is what the page runs first. It puts the look on the page before anything is drawn, so that a
 * window set to Light never shows a dark frame while the app starts (nor Dark a light one), and it draws into the
 * element the page has for it. React, the app and the daemon are stand-ins: what is checked is the order and the
 * wiring, which nothing else runs. */
import fs from "fs";
import path from "path";

const KEY = "fluxdm.settings.v1";

/* What the page looked like at each render, and what was drawn into. (The names start with "mock" so that the
 * factory may use them.) */
let mockDrawn = [];
function mockDraw(element) {
  mockDrawn.push({ into: element, look: document.documentElement.getAttribute("data-theme") });
}
jest.mock("react-dom/client", () => ({
  createRoot: (element) => ({ render: () => mockDraw(element) }),
}));
jest.mock("./Root", () => ({ __esModule: true, default: () => null }));

/* A computer that is set to light or to dark, for the browsers that can say so. */
function computerSetTo(look) {
  window.matchMedia = jest.fn(() => ({ matches: look === "light", addEventListener: jest.fn(), removeEventListener: jest.fn() }));
}

function startWith(saved) {
  if (saved !== undefined) window.localStorage.setItem(KEY, JSON.stringify(saved));
  jest.isolateModules(() => {
    require("./index");
  });
}

beforeEach(() => {
  mockDrawn = [];
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.removeAttribute("data-theme");
});
afterEach(() => {
  window.localStorage.clear();
  delete window.matchMedia;
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-theme");
});

describe("the entry point", () => {
  test("draws once, into the element the page has for it", () => {
    startWith();
    expect(mockDrawn).toHaveLength(1);
    expect(mockDrawn[0].into).toBe(document.getElementById("root"));
  });

  test("finds that element in the page it is served with", () => {
    const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
    expect(html).toMatch(/<div id="root"><\/div>/);
  });

  test.each([
    ["dark", "dark"],
    ["light", "light"],
  ])("draws a window that was left on %s in the %s look, with the look already on the page", (theme, look) => {
    startWith({ theme });
    expect(mockDrawn.map((frame) => frame.look)).toEqual([look]);
  });

  test("starts dark when nothing was ever chosen", () => {
    startWith();
    expect(mockDrawn.map((frame) => frame.look)).toEqual(["dark"]);
  });

  test("starts dark when the saved choice is not one the app has", () => {
    startWith({ theme: "pink" });
    expect(mockDrawn.map((frame) => frame.look)).toEqual(["dark"]);
  });

  test.each([
    ["light", "light"],
    ["dark", "dark"],
  ])("draws Match system in the look of a computer set to %s: %s", (computer, look) => {
    computerSetTo(computer);
    startWith({ theme: "system" });
    expect(mockDrawn.map((frame) => frame.look)).toEqual([look]);
    expect(window.matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: light)");
  });

  test("draws Match system in the dark look where the browser cannot say what the computer is set to", () => {
    startWith({ theme: "system" });
    expect(mockDrawn.map((frame) => frame.look)).toEqual(["dark"]);
  });
});
