/* The colour helpers the contrast tests stand on. If these were wrong, a colour pair could fail or pass for no reason
 * at all, so they are held to the values WCAG itself gives. */
import { contrast, luminance, over, parseColour, readRules, readStyleSheet, readTokens, resolveColour, stripComments } from "./colour";

describe("parseColour", () => {
  test.each([
    ["#fff", { r: 255, g: 255, b: 255, a: 1 }],
    ["#0a0a0a", { r: 10, g: 10, b: 10, a: 1 }],
    ["#4AF48A", { r: 74, g: 244, b: 138, a: 1 }],
    ["rgb(74, 244, 138)", { r: 74, g: 244, b: 138, a: 1 }],
    ["rgba(74,244,138,0.1)", { r: 74, g: 244, b: 138, a: 0.1 }],
    ["  #ccc ", { r: 204, g: 204, b: 204, a: 1 }],
  ])("reads %s", (text, colour) => {
    expect(parseColour(text)).toEqual(colour);
  });

  test.each(["red", "var(--green)", "#ffff", "#12345", "rgb(300, 0, 0)", "rgba(0, 0, 0, 2)", "", "transparent"])(
    "refuses %j, which it cannot read",
    (text) => {
      expect(() => parseColour(text)).toThrow(/colour/i);
    }
  );
});

describe("luminance and contrast", () => {
  test("white is 1 and black is 0", () => {
    expect(luminance(parseColour("#fff"))).toBeCloseTo(1, 10);
    expect(luminance(parseColour("#000"))).toBe(0);
  });

  test("black on white is 21:1 and a colour on itself is 1:1", () => {
    expect(contrast("#000", "#fff")).toBeCloseTo(21, 10);
    expect(contrast("#4af48a", "#4af48a")).toBe(1);
  });

  test("it does not matter which colour is the lighter", () => {
    expect(contrast("#8a8a8a", "#0a0a0a")).toBe(contrast("#0a0a0a", "#8a8a8a"));
  });

  // #767676 is the lightest grey that passes AA on white and #777 the darkest one that does not: the values the
  // WCAG material itself quotes
  test("#767676 on white is 4.54:1 and #777 on white is 4.48:1", () => {
    expect(contrast("#767676", "#fff")).toBeCloseTo(4.54, 2);
    expect(contrast("#777", "#fff")).toBeCloseTo(4.48, 2);
  });

  test("the dimmed text on the page is 5.73:1, the value worked out by hand", () => {
    expect(contrast("#8a8a8a", "#0a0a0a")).toBeCloseTo(5.73, 2);
  });

  test("a colour with transparency has no contrast of its own", () => {
    expect(() => contrast("rgba(0, 0, 0, 0.5)", "#fff")).toThrow(/opaque/);
    expect(() => contrast("#fff", parseColour("rgba(0, 0, 0, 0.5)"))).toThrow(/opaque/);
  });
});

describe("over", () => {
  test("lays a tint over its surface", () => {
    expect(over("rgba(255, 255, 255, 0.5)", "#000")).toEqual({ r: 127.5, g: 127.5, b: 127.5, a: 1 });
    expect(over(parseColour("rgba(74, 244, 138, 0.1)"), "#0a0a0a").g).toBeCloseTo(33.4, 5);
  });

  test("leaves an opaque colour as it was, and cannot lay anything over a see-through one", () => {
    expect(over("#4af48a", "#000")).toEqual({ r: 74, g: 244, b: 138, a: 1 });
    expect(() => over("#fff", "rgba(0, 0, 0, 0.5)")).toThrow(/opaque/);
  });

  test("makes a tint that contrast can read", () => {
    expect(contrast(over("rgba(74, 244, 138, 0.1)", "#0a0a0a"), "#4af48a")).toBeGreaterThan(10);
  });
});

describe("reading a style sheet", () => {
  const css = `
    @import "./other.css";
    /* a comment with { braces } in it */
    :root {
      --a:#111; --b : var(--a) ;
      /* --hidden:#222; */
      --font:"JetBrains Mono","Fira Code",monospace;
    }
    :root[data-theme="light"] { --a:#eee; color-scheme: light }
    body { color: var(--a); }
    @media (prefers-reduced-motion: reduce) {
      * { animation: none !important; }
    }
  `;

  test("strips comments, keeping what is around them", () => {
    expect(stripComments("a/* x */b/* y\nz */c")).toBe("abc");
  });

  test("reads every plain rule by its selector, not what is in an at-rule or an @import", () => {
    expect(Object.keys(readRules(css))).toEqual([":root", ':root[data-theme="light"]', "body"]);
    expect(readRules(css).body).toEqual({ color: "var(--a)" });
  });

  test("reads the tokens of :root, and of another selector when asked", () => {
    expect(readTokens(css)).toEqual({ "--a": "#111", "--b": "var(--a)", "--font": '"JetBrains Mono","Fira Code",monospace' });
    expect(readTokens(css, ':root[data-theme="light"]')).toEqual({ "--a": "#eee" });
  });

  test("says so when there is no such rule", () => {
    expect(() => readTokens(css, ".nothing")).toThrow("No rule for .nothing");
  });

  test("reads the tokens of the real tokens.css", () => {
    const tokens = readTokens(readStyleSheet("tokens.css"));
    expect(tokens["--bg-base"]).toBe("#0a0a0a");
    expect(Object.keys(tokens).length).toBeGreaterThan(10);
  });
});

describe("resolveColour", () => {
  const tokens = { "--a": "#111", "--b": "var(--a)", "--c": "var(--b)", "--loop": "var(--loop)", "--ping": "var(--pong)", "--pong": "var(--ping)", "--font": "monospace" };

  test("reads a colour that is written out", () => {
    expect(resolveColour("#fff", tokens)).toEqual({ r: 255, g: 255, b: 255, a: 1 });
  });

  test("follows a name to the colour it comes to, however many names that takes", () => {
    expect(resolveColour("var(--a)", tokens)).toEqual({ r: 17, g: 17, b: 17, a: 1 });
    expect(resolveColour("var( --c )", tokens)).toEqual({ r: 17, g: 17, b: 17, a: 1 });
  });

  test("fails for a name no token defines, for names that lead back to themselves and for a token that is no colour", () => {
    expect(() => resolveColour("var(--missing)", tokens)).toThrow("No token is named --missing");
    expect(() => resolveColour("var(--loop)", tokens)).toThrow(/itself/);
    expect(() => resolveColour("var(--ping)", tokens)).toThrow(/itself/);
    expect(() => resolveColour("var(--font)", tokens)).toThrow(/colour/);
  });
});
