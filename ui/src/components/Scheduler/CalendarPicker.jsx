/* FluxDM — Scheduler/CalendarPicker.jsx
 * A date and time, with the browser's native picker. `value` and `onChange` use the input's own text
 * ("2026-11-06T02:00"), which says nothing of a time zone: what moment it is depends on the zone the parent reads it
 * in, and model/zones.js (resolveLocal) turns it into the epoch seconds the daemon wants. */
import React from "react";
import { fieldEdge } from "../Shared/fieldEdge";

export default function CalendarPicker({ id, value, onChange, min, invalid = false, disabled = false, describedBy }) {
  return (
    <input
      id={id}
      type="datetime-local"
      value={value}
      min={min}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      aria-invalid={invalid}
      aria-describedby={describedBy}
      style={{
        width: "100%",
        background: "var(--bg-base)",
        border: fieldEdge(invalid),
        borderRadius: 6,
        padding: "9px 12px",
        color: "var(--text-strong)",
        fontFamily: "monospace",
        fontSize: 12,
      }}
    />
  );
}
