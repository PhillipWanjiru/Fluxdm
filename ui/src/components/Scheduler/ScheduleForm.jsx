/* FluxDM — Scheduler/ScheduleForm.jsx
 * Makes a task: a download to start, when, on the clocks of which time zone, and how often. Only downloads that resuming
 * makes sense for are offered (model/tasks.js, SCHEDULABLE_STATES). What is wrong with the input is said beside the
 * field, and what the daemon refuses is said above the buttons. The zone stays as it was chosen after a task is made,
 * as a time zone is not something a person changes from one task to the next. */
import React, { useState } from "react";
import ScheduleFields, { SCHEDULER_LOOK } from "./ScheduleFields";
import { validateTask } from "../../model/tasks";
import { browserZone, resolveLocal } from "../../model/zones";

const { label, field, hint } = SCHEDULER_LOOK;

/* candidates: the downloads to choose from, as the list knows them. onCreate({ downloadId, triggerAt, repeatSecs,
 * zone }) makes the task and rejects with an Error whose message is fit to show. */
export default function ScheduleForm({ candidates, onCreate, now = Date.now }) {
  const [downloadId, setDownloadId] = useState("");
  const [when, setWhen] = useState("");
  const [zone, setZone] = useState(browserZone);
  const [repeat, setRepeat] = useState("0");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState("");

  const check = () => validateTask({ downloadId: downloadId === "" ? NaN : Number(downloadId), when, zone, nowMs: now() });
  const problem = check();
  const shown = tried ? problem : null;

  const change = (patch) => {
    if ("when" in patch) setWhen(patch.when);
    if ("zone" in patch) setZone(patch.zone);
    if ("repeat" in patch) setRepeat(patch.repeat);
    setRefusal("");
  };

  const submit = async (event) => {
    event.preventDefault();
    setTried(true);
    if (busy) return;
    /* checked again at the moment of sending: the time that was in the future when typed may not be any more */
    if (check()) return;
    setBusy(true);
    setRefusal("");
    try {
      await onCreate({ downloadId: Number(downloadId), triggerAt: resolveLocal(when, zone).secs, repeatSecs: Number(repeat), zone });
      setDownloadId("");
      setWhen("");
      setRepeat("0");
      setTried(false);
    } catch (error) {
      setRefusal(error.message);
    } finally {
      setBusy(false);
    }
  };

  const none = candidates.length === 0;

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-labelledby="schedule-title"
      style={{ background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 8, padding: 16, marginBottom: 20 }}
    >
      <div id="schedule-title" style={{ fontSize: 10, color: "var(--text-dim)", letterSpacing: 1, marginBottom: 12 }}>
        NEW SCHEDULE
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px 12px", alignItems: "start" }}>
        <div>
          <label htmlFor="schedule-download" style={label}>DOWNLOAD</label>
          <select
            id="schedule-download"
            value={downloadId}
            disabled={none || busy}
            onChange={(e) => { setDownloadId(e.target.value); setRefusal(""); }}
            aria-invalid={shown?.field === "download"}
            aria-describedby="schedule-download-help"
            style={field(shown?.field === "download")}
          >
            <option value="">{none ? "Nothing to schedule" : "Choose a download…"}</option>
            {candidates.map((d) => (
              <option key={d.id} value={d.id}>{`${d.name} (${d.state})`}</option>
            ))}
          </select>
          <div id="schedule-download-help" style={hint(shown?.field === "download")}>
            {shown?.field === "download"
              ? shown.message
              : none
                ? "Pause a download, or wait for one to fail: it can then be started at a time you choose."
                : "A paused download is resumed, a failed one is tried again."}
          </div>
        </div>

        <ScheduleFields idPrefix="schedule" when={when} zone={zone} repeat={repeat} onChange={change} problem={shown} busy={busy} now={now} />
      </div>

      {refusal && (
        <div role="alert" style={{ margin: "4px 0 0", padding: "8px 10px", background: "var(--red-bg)", border: "1px solid var(--red)", borderRadius: 6, color: "var(--red)", fontSize: 11, wordBreak: "break-word" }}>
          {refusal}
        </div>
      )}

      <button
        type="submit"
        disabled={busy || none}
        style={{ marginTop: 12, padding: "9px 18px", background: "var(--green-bg)", border: "1px solid var(--green)", borderRadius: 6, color: "var(--green)", fontSize: 11, fontWeight: 700, letterSpacing: 1, cursor: busy ? "wait" : none ? "default" : "pointer", opacity: none ? 0.5 : 1, fontFamily: "monospace" }}
      >
        {busy ? "SCHEDULING…" : "SCHEDULE"}
      </button>
    </form>
  );
}
