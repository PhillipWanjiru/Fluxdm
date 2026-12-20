/* FluxDM — Scheduler/ScheduleFields.jsx
 * The three fields that say when a download starts: the time, the time zone whose clocks that time is read on, and how
 * often it repeats. The scheduler's form and the new-download dialog both ask for them and lay them out as they need,
 * so this is the three fields and nothing around them (a fragment, for the grid of its parent). `idPrefix` keeps the
 * ids of the two apart: both can be on the page at once. The three wear the scheduler's look (SCHEDULER_LOOK), which is
 * the app's own for a field.
 *
 * The zone matters twice. It says what the time typed is (02:00 in Nairobi is not 02:00 in New York), and for a repeat of
 * whole days it is the clock the daemon keeps to when the clocks change (model/tasks.js, service/Recurrence). The zone
 * of this computer is offered first and is always in the list. What is wrong is said by the parent (`problem`, from
 * validateWhen) because the parent decides when to say it. */
import React, { useMemo } from "react";
import CalendarPicker from "./CalendarPicker";
import { REPEAT_CHOICES, followsClock } from "../../model/tasks";
import { browserZone, formatWhen, isKnownZone, resolveLocal, wallClock, zoneChoices } from "../../model/zones";
import { fieldEdge } from "../Shared/fieldEdge";

/* How the fields look: a label above, the field with the edge that fieldEdge gives it, and a line of hint below. */
export const SCHEDULER_LOOK = {
  label: { fontSize: 10, color: "var(--text-dim)", letterSpacing: 1, display: "block", marginBottom: 6 },
  field: (bad) => ({
    width: "100%", background: "var(--bg-base)", border: fieldEdge(bad), borderRadius: 6,
    padding: "9px 12px", color: "var(--text-strong)", fontFamily: "monospace", fontSize: 12,
  }),
  hint: (bad) => ({ fontSize: 9, color: bad ? "var(--red)" : "var(--text-dim)", marginTop: 6, minHeight: 11 }),
};

/* when: the text of the datetime-local input. zone: a zone name. repeat: seconds, as the text of the select. onChange
 * gets what changed: { when }, { zone } or { repeat }. now: the clock, for the earliest time the picker offers. */
export default function ScheduleFields({ idPrefix, when, zone, repeat, onChange, problem = null, busy = false, now = Date.now }) {
  const look = SCHEDULER_LOOK;
  const here = useMemo(() => browserZone(), []);
  const others = useMemo(() => zoneChoices(here).filter((name) => name !== here), [here]);
  const time = resolveLocal(when, zone);
  const badWhen = problem?.field === "when";
  const badZone = problem?.field === "zone";

  /* What is worth saying under the time when nothing is wrong with it: a time the clocks read twice is the first of the
   * two, and a time in another zone is also a time here. */
  const timeHint = badWhen
    ? problem.message
    : time.kind === "ok" && time.repeated
      ? "That time comes twice that day, when the clocks go back: the first is used."
      : time.kind === "ok" && zone !== here
        ? `That is ${formatWhen(time.secs)} here.`
        : "";
  const zoneHint = badZone
    ? problem.message
    : followsClock(Number(repeat))
      ? "A repeat of whole days keeps this clock time when the clocks change."
      : "";

  return (
    <>
      <div>
        <label htmlFor={`${idPrefix}-when`} style={look.label}>START AT</label>
        <CalendarPicker
          id={`${idPrefix}-when`}
          value={when}
          onChange={(value) => onChange({ when: value })}
          min={wallClock(now(), isKnownZone(zone) ? zone : here)}
          invalid={badWhen}
          disabled={busy}
          describedBy={`${idPrefix}-when-help`}
        />
        <div id={`${idPrefix}-when-help`} style={look.hint(badWhen)}>{timeHint}</div>
      </div>

      <div>
        <label htmlFor={`${idPrefix}-zone`} style={look.label}>TIME ZONE</label>
        <select
          id={`${idPrefix}-zone`}
          value={zone}
          disabled={busy}
          onChange={(e) => onChange({ zone: e.target.value })}
          aria-invalid={badZone}
          aria-describedby={`${idPrefix}-zone-help`}
          style={look.field(badZone)}
        >
          <optgroup label="This computer">
            <option value={here}>{here}</option>
          </optgroup>
          <optgroup label="All time zones">
            {others.map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </optgroup>
        </select>
        <div id={`${idPrefix}-zone-help`} style={look.hint(badZone)}>{zoneHint}</div>
      </div>

      <div>
        <label htmlFor={`${idPrefix}-repeat`} style={look.label}>REPEAT</label>
        <select
          id={`${idPrefix}-repeat`}
          value={repeat}
          disabled={busy}
          onChange={(e) => onChange({ repeat: e.target.value })}
          style={look.field(false)}
        >
          {REPEAT_CHOICES.map(({ secs, label: text }) => (
            <option key={secs} value={secs}>{text}</option>
          ))}
        </select>
        <div style={look.hint(false)} />
      </div>
    </>
  );
}
