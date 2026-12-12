import { State } from "../../model/downloads";
import { Phase } from "../../model/tasks";
import { FILE_TYPES } from "../Downloads/FileIcon";
import { badgeOf } from "../Downloads/StatusBadge";
import { PHASE_BADGES } from "../Scheduler/TaskCard";
import { TONES } from "./tones";

const colours = ({ color, bg, line }) => ({ color, bg, line });

describe("TONES", () => {
  test("are the five accents and a grey, each with a colour, a tint and a line, all names from tokens.css", () => {
    expect(Object.keys(TONES)).toEqual(["green", "blue", "amber", "red", "purple", "grey"]);
    for (const accent of ["green", "blue", "amber", "red", "purple"]) {
      expect(TONES[accent]).toEqual({ color: `var(--${accent})`, bg: `var(--${accent}-bg)`, line: `var(--${accent}-line)` });
    }
    expect(TONES.grey).toEqual({ color: "var(--text-dim)", bg: "var(--grey-bg)", line: "var(--border)" });
  });

  test("cannot be changed from outside, so one place cannot recolour another", () => {
    expect(Object.isFrozen(TONES)).toBe(true);
    for (const tone of Object.values(TONES)) expect(Object.isFrozen(tone)).toBe(true);
    expect(() => {
      TONES.green.color = "red";
    }).toThrow(TypeError);
  });

  test("have no colour typed into them, only names: a line that is a colour with two digits added is no colour", () => {
    for (const tone of Object.values(TONES)) {
      for (const value of Object.values(tone)) expect(value).toMatch(/^var\(--[a-z-]+\)$/);
    }
  });
});

describe("what is drawn in which tone", () => {
  test.each([
    [State.DOWNLOADING, "RUNNING", "green"],
    [State.COMPLETE, "DONE", "blue"],
    [State.QUEUED, "QUEUE", "amber"],
    [State.PAUSED, "PAUSED", "grey"],
    [State.FAILED, "FAILED", "red"],
  ])("the badge of a download in state %s says %s in %s", (state, label, tone) => {
    expect(badgeOf(state)).toMatchObject({ label, ...colours(TONES[tone]) });
  });

  test("a badge that may be out of date is grey and says what it said", () => {
    for (const state of Object.values(State)) {
      expect(badgeOf(state, true)).toMatchObject({ label: badgeOf(state).label, ...colours(TONES.grey) });
    }
  });

  test("a state no badge is made for is a queued one", () => {
    expect(badgeOf(99)).toEqual(badgeOf(State.QUEUED));
    expect(badgeOf(undefined)).toEqual(badgeOf(State.QUEUED));
  });

  test.each([
    ["iso", "ISO", "blue"],
    ["archive", "ZIP", "amber"],
    ["video", "VID", "green"],
    ["audio", "AUD", "purple"],
    ["pdf", "PDF", "red"],
    ["default", "FILE", "grey"],
  ])("the icon of a %s file says %s in %s", (type, label, tone) => {
    expect(FILE_TYPES[type]).toMatchObject({ label, ...colours(TONES[tone]) });
  });

  test.each([
    [Phase.WAITING, "WAITING", "green"],
    [Phase.DUE, "DUE", "amber"],
    [Phase.FINISHED, "FINISHED", "grey"],
  ])("the badge of a task that is %s says %s in %s", (phase, label, tone) => {
    expect(PHASE_BADGES[phase]).toMatchObject({ label, ...colours(TONES[tone]) });
  });
});
