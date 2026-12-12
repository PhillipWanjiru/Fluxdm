/* FluxDM — Shared/tones.js
 * What things share when they say the same: a badge, a file icon, a task's phase, a button, a toggle that is on.
 * A tone is the colour of the text (and of the lines and bars drawn with it), the tint behind it, and the edge of a
 * tinted thing, each a name from styles/tokens.css, so that all of them follow the look the page is in.
 *
 * The edge is a name of its own because it cannot be made from the colour: `${color}33` is not a colour once the
 * colour is var(--green), and the browser then drops the whole border. The names are written out, not built from
 * the tone's name, so that the test that reads the sources for every name in use can see them. */
const tone = (color, bg, line) => Object.freeze({ color, bg, line });

export const TONES = Object.freeze({
  green: tone("var(--green)", "var(--green-bg)", "var(--green-line)"),
  blue: tone("var(--blue)", "var(--blue-bg)", "var(--blue-line)"),
  amber: tone("var(--amber)", "var(--amber-bg)", "var(--amber-line)"),
  red: tone("var(--red)", "var(--red-bg)", "var(--red-line)"),
  purple: tone("var(--purple)", "var(--purple-bg)", "var(--purple-line)"),
  /* what is neither good nor bad: a paused download, a finished task, a file of no known kind */
  grey: tone("var(--text-dim)", "var(--grey-bg)", "var(--border)"),
});
