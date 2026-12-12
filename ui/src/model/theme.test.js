import { Look, THEME_CHOICES, Theme, isTheme, lookOf } from "./theme";

describe("theme choices", () => {
  test("are dark, light and match system, in that order, with the words the tab shows", () => {
    expect(THEME_CHOICES).toEqual([
      { value: "dark", label: "Dark" },
      { value: "light", label: "Light" },
      { value: "system", label: "Match system" },
    ]);
    expect(THEME_CHOICES.map((c) => c.value)).toEqual(Object.values(Theme));
  });

  test("cannot be changed from outside", () => {
    expect(Object.isFrozen(Theme)).toBe(true);
    expect(Object.isFrozen(Look)).toBe(true);
    expect(Object.isFrozen(THEME_CHOICES)).toBe(true);
  });
});

describe("isTheme", () => {
  test.each(["dark", "light", "system"])("accepts %s", (value) => {
    expect(isTheme(value)).toBe(true);
  });

  test.each(["", "Dark", "pink", "auto", " dark", null, undefined, 0, 1, true, {}, [], ["dark"]])("refuses %j", (value) => {
    expect(isTheme(value)).toBe(false);
  });
});

describe("lookOf", () => {
  test("dark is dark and light is light, whatever the computer is set to", () => {
    for (const systemIsLight of [true, false, undefined]) {
      expect(lookOf(Theme.DARK, systemIsLight)).toBe(Look.DARK);
      expect(lookOf(Theme.LIGHT, systemIsLight)).toBe(Look.LIGHT);
    }
  });

  test("match system is what the computer is set to, and dark when that is not known", () => {
    expect(lookOf(Theme.SYSTEM, true)).toBe(Look.LIGHT);
    expect(lookOf(Theme.SYSTEM, false)).toBe(Look.DARK);
    expect(lookOf(Theme.SYSTEM)).toBe(Look.DARK);
  });

  test.each(["pink", "", undefined, null, 7, "LIGHT", "System"])("%j is no choice, so it is dark, even on a light computer", (value) => {
    expect(lookOf(value, true)).toBe(Look.DARK);
    expect(lookOf(value, false)).toBe(Look.DARK);
  });
});
