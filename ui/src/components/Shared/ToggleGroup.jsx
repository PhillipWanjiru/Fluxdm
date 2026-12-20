/* FluxDM — Shared/ToggleGroup.jsx
 * A named group of buttons of which one is on: how many segments, which theme. Each button says whether it is
 * pressed (aria-pressed) and the group has the name a screen reader reads on reaching it. The buttons are the page's
 * ordinary buttons, so Tab, Space and Enter do what they do everywhere, and the focus ring is global.css's.
 *
 * choices: values (shown as format(value)) or { value, label }. onChange(value) is called for the button clicked,
 * also when it is the one that is on already, since "on" is not something a click can take away. describedBy is the id
 * of the text under the group that says what the choice means, which a screen reader reads on reaching the group. */
import React from "react";
import { TONES } from "./tones";

const asChoice = (choice, format) =>
  choice !== null && typeof choice === "object" ? choice : { value: choice, label: format(choice) };

export default function ToggleGroup({ label, choices, value, onChange, format = String, disabled = false, describedBy, style }) {
  return (
    <div role="group" aria-label={label} aria-describedby={describedBy} style={{ display: "flex", gap: 4, ...style }}>
      {choices.map((choice) => {
        const { value: own, label: text } = asChoice(choice, format);
        const on = own === value;
        return (
          <button
            key={String(own)}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(own)}
            style={{
              flex: 1, padding: "8px 0", fontSize: 12, fontFamily: "inherit", borderRadius: 6,
              background: on ? TONES.green.bg : "var(--bg-panel)",
              border: `1px solid ${on ? TONES.green.color : "var(--border)"}`,
              color: on ? TONES.green.color : "var(--text-dim)",
              cursor: disabled ? "default" : "pointer",
            }}
          >
            {text}
          </button>
        );
      })}
    </div>
  );
}
