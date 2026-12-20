/* The colours of the interface, in both looks. Every colour is a name in tokens.css, and these tests read that file
 * and the sources, so they fail for: a colour typed anywhere else, a name one look lacks, a name nothing uses, a name
 * that is misspelt, and any pair that is drawn under WCAG 2.1 AA: 4.5:1 for text (1.4.3), 3:1 for whatever has to be
 * seen to use the interface (1.4.11), a focus ring that can be seen (2.4.7), and less motion for whoever asks.
 * The pairs come from the colour tables of the components, so a colour changed in one is checked at once. */
import { contrast, parseColour, readRules, readStyleSheet, readTokens, resolveColour, stripComments } from "../testing/colour";
import { listSources } from "../testing/sources";
import { State } from "../model/downloads";
import { Phase } from "../model/tasks";
import { barColour } from "../components/Downloads/SegmentBar";
import { badgeOf } from "../components/Downloads/StatusBadge";
import { FILE_TYPES } from "../components/Downloads/FileIcon";
import { PHASE_BADGES } from "../components/Scheduler/TaskCard";
import { TONES } from "../components/Shared/tones";
import { fieldEdge } from "../components/Shared/fieldEdge";

const AA_TEXT = 4.5;
const AA_GRAPHIC = 3;

const css = readStyleSheet("tokens.css");
const LIGHT_SELECTOR = ':root[data-theme="light"]';
const DARK = readTokens(css);
const LIGHT = readTokens(css, LIGHT_SELECTOR);
/* A look as the browser sees it: what the look sets, and the rest from :root */
const LOOKS = { dark: DARK, light: { ...DARK, ...LIGHT } };
const NOT_COLOURS = ["--font-mono"];
const COLOUR_NAMES = Object.keys(DARK).filter((name) => !NOT_COLOURS.includes(name));

/* What the interface is drawn on: the page, a panel, a hovered row and the box of a dialog. */
const SURFACES = ["--bg-base", "--bg-panel", "--bg-hover", "--bg-dialog"].map((name) => `var(${name})`);
const TEXTS = ["--text-strong", "--text-main", "--text-dim", "--green", "--blue", "--amber", "--red", "--purple"].map((name) => `var(${name})`);
const TRACK = "var(--border)"; // what the unfilled part of a bar is drawn in

const pairs = (foregrounds, backgrounds) => foregrounds.flatMap((fg) => backgrounds.map((bg) => [fg, bg]));
const statesAndMuted = Object.values(State).flatMap((state) => [[state, false], [state, true]]);

describe.each(Object.keys(LOOKS))("the %s look", (look) => {
  const tokens = LOOKS[look];
  const ratio = (foreground, background) => contrast(resolveColour(foreground, tokens), resolveColour(background, tokens));

  describe("text", () => {
    test.each(pairs(TEXTS, SURFACES))("%s on %s is at least 4.5:1", (foreground, background) => {
      expect(ratio(foreground, background)).toBeGreaterThanOrEqual(AA_TEXT);
    });

    test("is drawn on every surface, in every text colour, so the loop above checks something", () => {
      expect(pairs(TEXTS, SURFACES)).toHaveLength(32);
    });

    test.each(Object.entries(TONES))("the %s tone reads on its own tint, which is what a badge, an icon, an alert and a toggle that is on are drawn in", (_name, tone) => {
      expect(ratio(tone.color, tone.bg)).toBeGreaterThanOrEqual(AA_TEXT);
    });

    test("the text of a solid accent button reads on the accent", () => {
      expect(ratio("var(--on-accent)", "var(--green)")).toBeGreaterThanOrEqual(AA_TEXT);
    });
  });

  describe("what has to be seen to use the interface", () => {
    test.each(SURFACES)("the edge of a field is at least 3:1 on %s", (surface) => {
      expect(ratio("var(--border-control)", surface)).toBeGreaterThanOrEqual(AA_GRAPHIC);
    });

    test.each(SURFACES)("the focus ring is at least 3:1 on %s", (surface) => {
      expect(ratio("var(--focus)", surface)).toBeGreaterThanOrEqual(AA_GRAPHIC);
    });

    test.each(SURFACES)("the red of a refused field is at least 3:1 on %s", (surface) => {
      expect(ratio("var(--red)", surface)).toBeGreaterThanOrEqual(AA_GRAPHIC);
    });

    test.each(statesAndMuted)("the bar of a %s download (muted: %s) is at least 3:1 on its track", (state, muted) => {
      expect(ratio(barColour(state, muted), TRACK)).toBeGreaterThanOrEqual(AA_GRAPHIC);
    });
  });

  describe("badges and icons", () => {
    test.each(statesAndMuted)("the %s badge (muted: %s) reads at 4.5:1 or more", (state, muted) => {
      const { color, bg } = badgeOf(state, muted);
      expect(ratio(color, bg)).toBeGreaterThanOrEqual(AA_TEXT);
    });

    test.each(Object.values(Phase))("the %s badge of a scheduled task reads at 4.5:1 or more", (phase) => {
      const { color, bg } = PHASE_BADGES[phase];
      expect(ratio(color, bg)).toBeGreaterThanOrEqual(AA_TEXT);
    });

    test.each(Object.entries(FILE_TYPES))("the %s file icon reads at 4.5:1 or more", (_type, { color, bg }) => {
      expect(ratio(color, bg)).toBeGreaterThanOrEqual(AA_TEXT);
    });
  });
});

describe("the tables the pairs come from", () => {
  test("a bar is dimmed when paused, queued or stale, and keeps its own colour otherwise", () => {
    expect(barColour(State.PAUSED)).toBe("var(--text-dim)");
    expect(barColour(State.QUEUED)).toBe("var(--text-dim)");
    for (const state of Object.values(State)) expect(barColour(state, true)).toBe("var(--text-dim)");
    expect(barColour(State.DOWNLOADING)).toBe("var(--green)");
    expect(barColour(State.COMPLETE)).toBe("var(--blue)");
    expect(barColour(State.FAILED)).toBe("var(--red)");
  });

  test("has a badge for each phase and each kind of file, so the loops above are not empty", () => {
    expect(Object.keys(PHASE_BADGES).sort()).toEqual(Object.values(Phase).sort());
    expect(Object.keys(FILE_TYPES)).toEqual(expect.arrayContaining(["default", "iso", "archive", "video", "audio", "pdf"]));
  });

  test("a field's edge is the control edge, or red when what is typed is refused", () => {
    expect(fieldEdge(false)).toBe("1px solid var(--border-control)");
    expect(fieldEdge()).toBe("1px solid var(--border-control)");
    expect(fieldEdge(true)).toBe("1px solid var(--red)");
  });
});

describe("tokens.css", () => {
  test("has a rule for each look, and no other", () => {
    expect(Object.keys(readRules(css))).toEqual([":root", LIGHT_SELECTOR]);
  });

  test("sets color-scheme for each look, so the date picker and the scrollbars follow", () => {
    expect(readRules(css)[":root"]["color-scheme"]).toBe("dark");
    expect(readRules(css)[LIGHT_SELECTOR]["color-scheme"]).toBe("light");
  });

  test("defines every colour in both looks: the light look has all the names the dark one has, and none of its own", () => {
    const lacking = COLOUR_NAMES.filter((name) => !(name in LIGHT));
    const extra = Object.keys(LIGHT).filter((name) => !(name in DARK));
    expect({ lacking, extra }).toEqual({ lacking: [], extra: [] });
  });

  test.each(Object.keys(LOOKS))("every colour of the %s look is one the contrast tests can read", (look) => {
    for (const name of COLOUR_NAMES) expect(() => parseColour(LOOKS[look][name])).not.toThrow();
  });

  test("the dark look is dark and the light look is light, which a copy that was not changed would not be", () => {
    const luminance = (tokens, name) => contrast(resolveColour(`var(${name})`, tokens), { r: 0, g: 0, b: 0, a: 1 });
    expect(luminance(LOOKS.dark, "--bg-base")).toBeLessThan(1.2);
    expect(luminance(LOOKS.light, "--bg-base")).toBeGreaterThan(15);
    expect(luminance(LOOKS.dark, "--text-main")).toBeGreaterThan(8);
    expect(luminance(LOOKS.light, "--text-main")).toBeLessThan(3);
  });
});

describe("the sources", () => {
  const sources = listSources();
  const shipped = (extension) => sources.filter(({ file }) => file.endsWith(extension));
  const withoutComments = (text) => stripComments(text).replace(/(^|[\s;{}()])\/\/.*$/gm, "$1");

  test("find the files that ship, and not the tests", () => {
    const files = sources.map(({ file }) => file);
    expect(files).toEqual(expect.arrayContaining(["index.js", "styles/global.css", "styles/tokens.css", "components/Shared/Modal.jsx"]));
    expect(files.filter((file) => /\.test\./.test(file) || file.startsWith("testing/"))).toEqual([]);
  });

  describe("a colour", () => {
    const HEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/gi;
    const FUNCTION = /\b(?:rgba?|hsla?)\(/gi;
    const NAMED = /(["'])(?:white|black|red|green|blue|gray|grey|orange|yellow|purple|pink|brown|cyan|magenta|silver|gold|navy|teal|lime|maroon|olive|aqua|fuchsia)\1/gi;
    const typed = (text) => [...(text.match(HEX) || []), ...(text.match(FUNCTION) || []), ...(text.match(NAMED) || [])];

    test("is typed nowhere but in tokens.css", () => {
      const found = sources.filter(({ file }) => file !== "styles/tokens.css").flatMap(({ file, text }) => typed(withoutComments(text)).map((colour) => `${file}: ${colour}`));
      expect(found).toEqual([]);
    });

    test("is found, in the ways it is written", () => {
      for (const written of ["#fff", "#FFFFFF", "#ffffff80", "#abcd", 'color: "#0a0a0a"', "rgb(0,0,0)", "rgba(0, 0, 0, .5)", "hsl(0 0% 0%)", "HSLA(0,0%,0%,1)", '"white"', "'red'", '"Grey"']) {
        expect(typed(written)).not.toEqual([]);
      }
      const kept = [
        "url(#gradient)", "var(--green)", '"#root"', "color: inherit", "transparent", '"greenhouse"',
        // eslint-disable-next-line no-template-curly-in-string -- source text that holds a template literal
        "console.error(`#${id}`)",
        "https://example.com/#anchor", "tone.green", "getColor(x)",
      ];
      for (const written of kept) expect(typed(written)).toEqual([]);
    });

    test("is not found in a comment, which may say what it replaced", () => {
      expect(typed(withoutComments("/* was #555 */ a(); // was #666\nb(); https://x.example/a // #999"))).toEqual([]);
      expect(typed(withoutComments("a(); /* x */ color: #fff"))).toEqual(["#fff"]);
    });

    /* `${colour}33` made an edge from a colour, which worked while the colour was a hex. Once it is var(--green) it
     * is not a colour at all, and the browser drops the whole border: the edge of a tone is a name of its own. */
    const WITH_DIGITS = /\$\{[^}]*(?:colou?r|tone|accent|line)[^}]*\}[0-9a-f]{2}(?![0-9a-z])/gi;

    test("is not made from another by adding digits to it", () => {
      const made = sources.flatMap(({ file, text }) => (withoutComments(text).match(WITH_DIGITS) || []).map((found) => `${file}: ${found}`));
      expect(made).toEqual([]);
    });

    test("the pattern finds that, and not the text that follows a value", () => {
      // eslint-disable-next-line no-template-curly-in-string -- source text that holds template literals
      for (const written of ["`1px solid ${color}33`", "`${tone.color}55`", "`${accent}1a)`", "`${s.line}ff`"]) {
        expect(written.match(WITH_DIGITS)).toHaveLength(1);
      }
      // eslint-disable-next-line no-template-curly-in-string -- source text that holds template literals
      for (const kept of ["`1px solid ${tone.line}`", "`${count}px`", "`${name}.json`", "`${n} items`", "`${tone.color}`", "`${colour}12px`"]) {
        expect(kept.match(WITH_DIGITS)).toBeNull();
      }
    });
  });

  describe("a name", () => {
    const REFERENCE = /var\(\s*(--[\w-]+)/g;
    const used = sources.flatMap(({ file, text }) => [...withoutComments(text).matchAll(REFERENCE)].map((m) => ({ file, name: m[1] })));
    const defined = new Set([...Object.keys(DARK), ...Object.keys(LIGHT)]);

    test("is defined, wherever it is used: none is misspelt", () => {
      const unknown = used.filter(({ name }) => !defined.has(name)).map(({ file, name }) => `${file}: ${name}`);
      expect(unknown).toEqual([]);
    });

    test("is used somewhere, or it is not needed: none is left behind", () => {
      const names = new Set(used.map(({ name }) => name));
      expect([...defined].filter((name) => !names.has(name))).toEqual([]);
    });

    test("is found, in the ways it is used", () => {
      expect([..."color: var(--text-dim); a: var( --green ) b: var(--red-bg, #000)".matchAll(REFERENCE)].map((m) => m[1])).toEqual(["--text-dim", "--green", "--red-bg"]);
    });
  });

  /* The browser draws its own parts (the date picker, the scrollbars, a field's controls) in the scheme the page
   * says it is in. tokens.css says it, once for each look: a component that says it as well (the date field did,
   * "dark") keeps those parts dark on the light page. */
  describe("color-scheme", () => {
    const SETS = /(?<![-\w])(?:color-scheme|colorScheme)["']?\s*:/g;

    test("is set in tokens.css and nowhere else", () => {
      const setting = sources.filter(({ text }) => withoutComments(text).match(SETS)).map(({ file }) => file);
      expect(setting).toEqual(["styles/tokens.css"]);
    });

    test("the pattern catches the ways of writing it, and not the media query that asks for it", () => {
      for (const written of ['colorScheme: "dark"', "colorScheme:'light'", "color-scheme: dark;", '"color-scheme": "light"', "style={{colorScheme:\"dark\"}}"]) {
        expect(written.match(SETS)).toHaveLength(1);
      }
      for (const kept of ["(prefers-color-scheme: light)", "prefers-color-scheme: dark", "colorSchemes: []", "scheme: dark"]) {
        expect(kept.match(SETS)).toBeNull();
      }
    });
  });

  /* A keyboard user finds their place by the ring. Whatever hides it has to be the one thing that only script ever
   * focuses: the dialog's own box. */
  describe("outline", () => {
    const HIDES = /\boutline(?:-?(?:style|width))?["']?\s*:\s*["']?(?:none|0)(?![\w.%-])/gi;

    test("is hidden nowhere but on the box of a dialog", () => {
      const hiding = sources.filter(({ text }) => withoutComments(text).match(HIDES)).map(({ file }) => file);
      expect(hiding).toEqual(["components/Shared/Modal.jsx"]);
    });

    test("is hidden once in the dialog's file, for the box and for nothing else", () => {
      const modal = sources.find(({ file }) => file === "components/Shared/Modal.jsx");
      expect(withoutComments(modal.text).match(HIDES)).toHaveLength(1);
      expect(modal.text).toMatch(/tabIndex=\{-1\}[\s\S]*outline: "none"/);
    });

    test("the pattern catches the ways of writing it", () => {
      for (const written of ['outline: "none"', "outline:'none'", "outline: none;", "outline:0", 'outline: "0"', "outlineStyle: 'none'", "outline-width: 0;", '"outline": "none"', "OUTLINE: NONE"]) {
        expect(written.match(HIDES)).toHaveLength(1);
      }
      for (const kept of ["outline: 2px solid var(--focus)", "outlineOffset: 0", "outline-offset: 0;", "outline: 0.5px solid red", "outline: none-of-these"]) {
        expect(kept.match(HIDES)).toBeNull();
      }
    });
  });

  describe("every form field", () => {
    const FIELD = /<(?:input|select|textarea)\b/;
    const withFields = shipped(".jsx").filter(({ text }) => FIELD.test(text));

    /* A form that wears the look another file makes has its edge from where the look is made, and that file is among
     * those checked. (The scheduler's form has the look of the scheduler's three fields, so that the new-download dialog
     * and the form do not each carry a copy of it.) */
    const WEARS = { "components/Scheduler/ScheduleForm.jsx": "components/Scheduler/ScheduleFields.jsx" };
    const own = withFields.map(({ file }) => file).filter((file) => !(file in WEARS));

    test("is found: the fields of the dialogs, the settings and the scheduler, and the field every folder is typed in", () => {
      expect(withFields.map(({ file }) => file)).toEqual(
        expect.arrayContaining([
          "components/Modals/AddDownloadModal.jsx",
          "components/Scheduler/CalendarPicker.jsx",
          "components/Scheduler/ScheduleFields.jsx",
          "components/Scheduler/ScheduleForm.jsx",
          "components/Settings/GlobalLimit.jsx",
          "components/Shared/FolderField.jsx",
        ])
      );
    });

    test.each(own)("takes its edge from fieldEdge: %s", (file) => {
      const { text } = withFields.find((source) => source.file === file);
      expect(text).toMatch(/import \{ fieldEdge \} from "[./]+\/Shared\/fieldEdge"|import \{ fieldEdge \} from "\.\/fieldEdge"/);
      expect(text).toMatch(/border: ?fieldEdge\(/);
    });

    test.each(Object.entries(WEARS))("%s takes the look of its fields from %s, which is checked above", (file, lender) => {
      const { text } = withFields.find((source) => source.file === file);
      expect(own).toContain(lender);
      expect(text).toMatch(/import ScheduleFields, \{ SCHEDULER_LOOK \} from "\.\/ScheduleFields"/);
      expect(text).toMatch(/const \{[^}]*\bfield\b[^}]*\} = SCHEDULER_LOOK;/);
      expect(text).toMatch(/style=\{field\(/); /* and draws a field with it, which is why it is here */
    });

    test("does not spell the hairline of a panel as its edge", () => {
      const spelt = shipped(".jsx").filter(({ text }) => /["']var\(--red\)["']\s*:\s*["']var\(--border\)["']/.test(text));
      expect(spelt.map(({ file }) => file)).toEqual([]);
    });
  });

  describe("global.css", () => {
    const sheet = stripComments(readStyleSheet("global.css"));

    test("draws one focus ring, 2px, in the colour of the --focus token, round whatever :focus-visible reaches", () => {
      const rule = readRules(sheet)[":focus-visible"];
      expect(rule).toBeDefined();
      expect(rule.outline).toBe("2px solid var(--focus)");
      expect(Number.parseFloat(rule["outline-offset"])).toBeGreaterThanOrEqual(1);
      expect(DARK["--focus"]).toBeDefined();
      expect(LIGHT["--focus"]).toBeDefined();
    });

    test("is the only file that draws the ring", () => {
      const drawing = sources.filter(({ text }) => /:focus-visible/.test(withoutComments(text))).map(({ file }) => file);
      expect(drawing).toEqual(["styles/global.css"]);
    });

    test("ends animations and transitions for whoever asked for reduced motion, everywhere and over inline styles", () => {
      const block = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/.exec(sheet);
      expect(block).not.toBeNull();
      const rule = block[1];
      expect(rule).toMatch(/\*\s*,\s*\*::before\s*,\s*\*::after\s*\{/);
      // !important, because the bars write their transition in the style attribute
      expect(rule).toMatch(/animation\s*:\s*none\s*!important/);
      expect(rule).toMatch(/transition\s*:\s*none\s*!important/);
    });

    test("greys a placeholder to the dimmed text colour at full strength, so it is not left to the browser", () => {
      expect(readRules(sheet)["::placeholder"]).toEqual({ color: "var(--text-dim)", opacity: "1" });
    });
  });
});
