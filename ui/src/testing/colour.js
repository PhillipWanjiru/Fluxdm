/* FluxDM — testing/colour.js
 * What the contrast tests need: WCAG 2.1 contrast, and a reader for the names styles/tokens.css defines. Test code
 * only, so it reads the style sheets from disk, which the browser build never does.
 *
 * It throws on what it cannot read (a colour in a form it does not know, a name no token defines) because a test
 * that skips such a pair would pass for the wrong reason. */
import fs from "fs";
import path from "path";

const STYLES = path.join(__dirname, "..", "styles");

export const readStyleSheet = (name) => fs.readFileSync(path.join(STYLES, name), "utf8");

export const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");

const channel = (text) => Number.parseFloat(text);

/* "#rgb", "#rrggbb", "rgb(r, g, b)" and "rgba(r, g, b, a)" as { r, g, b, a }, the channels 0 to 255 and a 0 to 1. */
export function parseColour(text) {
  const value = String(text).trim().toLowerCase();
  let match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value);
  if (match) {
    const hex = match[1].length === 3 ? [...match[1]].map((c) => c + c).join("") : match[1];
    return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16), a: 1 };
  }
  match = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(value);
  if (match) {
    const [r, g, b] = [match[1], match[2], match[3]].map(channel);
    const a = match[4] === undefined ? 1 : channel(match[4]);
    if ([r, g, b].some((c) => c > 255) || a > 1) throw new Error(`Not a colour: ${JSON.stringify(text)}`);
    return { r, g, b, a };
  }
  throw new Error(`Not a colour this test can read: ${JSON.stringify(text)}`);
}

/* A colour with some transparency, as it looks on top of `background` (which must be opaque). */
export function over(colour, background) {
  const top = typeof colour === "string" ? parseColour(colour) : colour;
  const under = typeof background === "string" ? parseColour(background) : background;
  if (under.a !== 1) throw new Error("The background of a colour has to be opaque.");
  const mix = (a, b) => a * top.a + b * (1 - top.a);
  return { r: mix(top.r, under.r), g: mix(top.g, under.g), b: mix(top.b, under.b), a: 1 };
}

const linear = (c) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

/* The relative luminance WCAG 2.1 defines (1.4.3). */
export const luminance = ({ r, g, b }) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

/* The contrast ratio of two opaque colours, 1 to 21, whichever is the lighter. */
export function contrast(first, second) {
  const [a, b] = [first, second].map((c) => (typeof c === "string" ? parseColour(c) : c));
  if (a.a !== 1 || b.a !== 1) throw new Error("Contrast is only defined for opaque colours; lay the tint over its surface with over().");
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/* The declarations of every plain rule in `css`, by selector: { ":root": { "--green": "#4af48a", ... } }. Rules
 * inside an at-rule are not read. */
export function readRules(css) {
  const rules = {};
  const plain = stripComments(css)
    .replace(/@import[^;]*;/g, "")
    .replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  for (const [, selector, body] of plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = (rules[selector.trim().replace(/\s+/g, " ")] ??= {});
    for (const declaration of body.split(";")) {
      const at = declaration.indexOf(":");
      if (at > 0) declarations[declaration.slice(0, at).trim()] = declaration.slice(at + 1).trim();
    }
  }
  return rules;
}

/* The custom properties a rule defines: readTokens(css) is what :root says. */
export function readTokens(css, selector = ":root") {
  const declarations = readRules(css)[selector];
  if (!declarations) throw new Error(`No rule for ${selector}`);
  return Object.fromEntries(Object.entries(declarations).filter(([name]) => name.startsWith("--")));
}

/* A colour as written in the source ("var(--green)", "#fff") as { r, g, b, a }, following a name to what a token
 * says it is, however many tokens that takes. */
export function resolveColour(value, tokens) {
  let text = String(value).trim();
  const seen = new Set();
  for (let match = /^var\(\s*(--[\w-]+)\s*\)$/.exec(text); match; match = /^var\(\s*(--[\w-]+)\s*\)$/.exec(text)) {
    const name = match[1];
    if (seen.has(name)) throw new Error(`The token ${name} is defined in terms of itself`);
    seen.add(name);
    if (!(name in tokens)) throw new Error(`No token is named ${name}`);
    text = tokens[name].trim();
  }
  return parseColour(text);
}
