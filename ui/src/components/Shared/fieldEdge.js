/* FluxDM — Shared/fieldEdge.js
 * The edge of a form field: the control edge (--border-control, 3:1 or more on every surface a field sits on), or red
 * when what is typed is refused. Every field takes its edge from here, so that none is drawn again in the hairline
 * colour of a panel, which cannot be told from the surface behind it (styles/colours.test.js reads the sources for
 * the fields that do not). */
export const fieldEdge = (invalid = false) => `1px solid ${invalid ? "var(--red)" : "var(--border-control)"}`;
