/* FluxDM — model/theme.js
 * The choices of the Appearance tab, and the look each comes to. A choice is kept in the settings (store/persist.js);
 * a look is what styles/tokens.css defines names for, and what store/themeSync.js puts on the page. */

/* What can be chosen. "system" is not a look: it is whichever of the two the computer is set to at the moment. */
export const Theme = Object.freeze({ DARK: "dark", LIGHT: "light", SYSTEM: "system" });

/* The two looks tokens.css has a set of colours for. */
export const Look = Object.freeze({ DARK: "dark", LIGHT: "light" });

export const THEME_CHOICES = Object.freeze([
  { value: Theme.DARK, label: "Dark" },
  { value: Theme.LIGHT, label: "Light" },
  { value: Theme.SYSTEM, label: "Match system" },
]);

export const isTheme = (value) => Object.values(Theme).includes(value);

/* The look for a choice. Dark is the default: what is not a choice at all (a value from an older or damaged
 * settings file) comes to dark as well. systemIsLight says what the computer is set to, and only "system" reads it. */
export function lookOf(choice, systemIsLight = false) {
  if (choice === Theme.LIGHT) return Look.LIGHT;
  if (choice === Theme.SYSTEM && systemIsLight) return Look.LIGHT;
  return Look.DARK;
}
