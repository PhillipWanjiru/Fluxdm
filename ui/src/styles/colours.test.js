/* WCAG 2.1 AA for what the interface draws: 4.5:1 for text (1.4.3), 3:1 for whatever has to be seen to use it (1.4.11),
 * and a focus that can be seen (2.4.7), plus less motion for whoever asks (2.3.3's intent). The tests read the
 * names in tokens.css and the colour tables of the components, so a colour changed in either is checked at once;
 * the ones that read the sources fail for a control that goes back to hiding its focus or its edge. */
import { contrast, readRules, readStyleSheet, readTokens, resolveColour, stripComments } from "../testing/colour";
import { listSources } from "../testing/sources";
import { State } from "../model/downloads";
import { Phase } from "../model/tasks";
import { barColour } from "../components/Downloads/SegmentBar";
import { badgeOf } from "../components/Downloads/StatusBadge";
import { FILE_TYPES } from "../components/Downloads/FileIcon";
import { PHASE_BADGES } from "../components/Scheduler/TaskCard";
import { fieldEdge } from "../components/Shared/fieldEdge";

const AA_TEXT = 4.5;
const AA_GRAPHIC = 3;

const tokens = readTokens(readStyleSheet("tokens.css"));
const colour = (value) => resolveColour(value, tokens);
const ratio = (foreground, background) => contrast(colour(foreground), colour(background));

/* What the interface is drawn on: the page, a panel, a hovered row and the box of a dialog. */
const SURFACES = ["--bg-base", "--bg-panel", "--bg-hover", "--bg-dialog"].map((name) => `var(${name})`);
const TEXTS = ["--text-main", "--text-dim", "--green", "--blue", "--amber", "--red", "--purple"].map((name) => `var(${name})`);
const TRACK = "var(--border)"; // what the unfilled part of a bar is drawn in

const pairs = (foregrounds, backgrounds) => foregrounds.flatMap((fg) => backgrounds.map((bg) => [fg, bg]));

describe("text", () => {
  test.each(pairs(TEXTS, SURFACES))("%s on %s is at least 4.5:1", (foreground, background) => {
    expect(ratio(foreground, background)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  test("there are tokens for all of them, so the loop above checks something", () => {
    for (const name of [...TEXTS, ...SURFACES]) expect(() => colour(name)).not.toThrow();
    expect(TEXTS).toHaveLength(7);
    expect(SURFACES).toHaveLength(4);
  });
});

describe("what has to be seen to use the interface", () => {
  test.each(SURFACES)("the edge of a field is at least 3:1 on %s", (surface) => {
    expect(ratio("var(--border-control)", surface)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  test.each(SURFACES)("the focus ring is at least 3:1 on %s", (surface) => {
    expect(ratio("var(--focus)", surface)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  const states = Object.values(State).flatMap((state) => [[state, false], [state, true]]);

  test.each(states)("the bar of a %s download (muted: %s) is at least 3:1 on its track", (state, muted) => {
    expect(ratio(barColour(state, muted), TRACK)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  test("a paused or a queued bar, and one that shows the last known progress, are drawn in the dimmed text colour", () => {
    expect(barColour(State.PAUSED)).toBe("var(--text-dim)");
    expect(barColour(State.QUEUED)).toBe("var(--text-dim)");
    for (const state of Object.values(State)) expect(barColour(state, true)).toBe("var(--text-dim)");
  });

  test("a running, a finished and a failed bar keep their own colours", () => {
    expect(barColour(State.DOWNLOADING)).toBe("var(--green)");
    expect(barColour(State.COMPLETE)).toBe("var(--blue)");
    expect(barColour(State.FAILED)).toBe("var(--red)");
  });
});

describe("badges and icons", () => {
  const statuses = Object.values(State).flatMap((state) => [[state, false], [state, true]]);

  test.each(statuses)("the %s badge (muted: %s) reads at 4.5:1 or more", (state, muted) => {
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

  test("a badge for each phase and each kind of file exists, so the loops above are not empty", () => {
    expect(Object.keys(PHASE_BADGES).sort()).toEqual(Object.values(Phase).sort());
    expect(Object.keys(FILE_TYPES)).toEqual(expect.arrayContaining(["default", "iso", "archive", "video", "audio", "pdf"]));
  });
});

describe("a field's edge", () => {
  test("is the control edge, or red when what is typed is refused", () => {
    expect(fieldEdge(false)).toBe("1px solid var(--border-control)");
    expect(fieldEdge()).toBe("1px solid var(--border-control)");
    expect(fieldEdge(true)).toBe("1px solid var(--red)");
  });

  test("red is a colour a field can show on its surface", () => {
    for (const surface of SURFACES) expect(ratio("var(--red)", surface)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });
});

describe("the sources", () => {
  const sources = listSources();
  const shipped = (extension) => sources.filter(({ file }) => file.endsWith(extension));

  test("find the files that ship, and not the tests", () => {
    const files = sources.map(({ file }) => file);
    expect(files).toEqual(expect.arrayContaining(["index.js", "styles/global.css", "components/Shared/Modal.jsx"]));
    expect(files.filter((file) => /\.test\./.test(file) || file.startsWith("testing/"))).toEqual([]);
  });

  /* A keyboard user finds their place by the ring. Whatever hides it has to be the one thing that only script ever
   * focuses: the dialog's own box. */
  describe("outline", () => {
    const HIDES = /\boutline(?:-?(?:style|width))?["']?\s*:\s*["']?(?:none|0)(?![\w.%-])/gi;

    test("is hidden nowhere but on the box of a dialog", () => {
      const hiding = sources.filter(({ text }) => text.match(HIDES)).map(({ file }) => file);
      expect(hiding).toEqual(["components/Shared/Modal.jsx"]);
    });

    test("is hidden once in the dialog's file, for the box and for nothing else", () => {
      const modal = sources.find(({ file }) => file === "components/Shared/Modal.jsx");
      expect(modal.text.match(HIDES)).toHaveLength(1);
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

    test("is found: the fields of the dialogs, the settings and the scheduler", () => {
      expect(withFields.map(({ file }) => file)).toEqual(
        expect.arrayContaining([
          "components/Modals/AddDownloadModal.jsx",
          "components/Scheduler/CalendarPicker.jsx",
          "components/Scheduler/ScheduleForm.jsx",
          "components/Settings/GlobalLimit.jsx",
          "components/Settings/StorageSettings.jsx",
        ])
      );
    });

    test.each(withFields.map(({ file }) => file))("takes its edge from fieldEdge: %s", (file) => {
      const { text } = withFields.find((source) => source.file === file);
      expect(text).toMatch(/import \{ fieldEdge \} from "[./]+\/Shared\/fieldEdge"|import \{ fieldEdge \} from "\.\/fieldEdge"/);
      expect(text).toMatch(/border: ?fieldEdge\(/);
    });

    test("does not spell the hairline of a panel as its edge", () => {
      const spelt = shipped(".jsx").filter(({ text }) => /["']var\(--red\)["']\s*:\s*["']var\(--border\)["']/.test(text));
      expect(spelt.map(({ file }) => file)).toEqual([]);
    });
  });

  describe("global.css", () => {
    const css = stripComments(readStyleSheet("global.css"));

    test("draws one focus ring, 2px, in the colour of the --focus token, round whatever :focus-visible reaches", () => {
      const rule = readRules(css)[":focus-visible"];
      expect(rule).toBeDefined();
      expect(rule.outline).toBe("2px solid var(--focus)");
      expect(Number.parseFloat(rule["outline-offset"])).toBeGreaterThanOrEqual(1);
      expect(tokens["--focus"]).toBeDefined();
    });

    test("is the only file that draws the ring", () => {
      const drawing = sources.filter(({ text }) => /:focus-visible/.test(stripComments(text))).map(({ file }) => file);
      expect(drawing).toEqual(["styles/global.css"]);
    });

    test("ends animations and transitions for whoever asked for reduced motion, everywhere and over inline styles", () => {
      const block = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/.exec(css);
      expect(block).not.toBeNull();
      const rule = block[1];
      expect(rule).toMatch(/\*\s*,\s*\*::before\s*,\s*\*::after\s*\{/);
      // !important, because the bars write their transition in the style attribute
      expect(rule).toMatch(/animation\s*:\s*none\s*!important/);
      expect(rule).toMatch(/transition\s*:\s*none\s*!important/);
    });

    test("greys a placeholder to the dimmed text colour at full strength, so it is not left to the browser", () => {
      const rule = readRules(css)["::placeholder"];
      expect(rule).toEqual({ color: "var(--text-dim)", opacity: "1" });
    });
  });
});
