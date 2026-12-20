/* FluxDM — model/tasks.js
 * A scheduled task: at `triggerAt` the daemon resumes download `downloadId`; with `repeatSecs` above 0 it does
 * so again, otherwise the task switches itself off (service/SchedulerService, which looks every 10 seconds, so a
 * task fires up to 10 seconds late). Times are epoch seconds.
 *
 * A repeat of a whole number of days follows the clock of the task's `zone`: "every day at 02:00" is at 02:00 there
 * also after the clocks change for summer time (service/Recurrence). Any other repeat is that many real seconds
 * apart, and has no zone.
 *
 * The daemon refuses a task that makes no sense (api/SchedulerController: 400, 404 or 409, with a reason fit to
 * show), but what the form can tell as the user types is told at once: validateTask(). */
import { State } from "./downloads";
import { isKnownZone, resolveLocal } from "./zones";

const whole = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

export function taskFromDaemon(json) {
  const t = json || {};
  return {
    id: Number(t.id),
    downloadId: t.downloadId == null ? null : Number(t.downloadId),
    triggerAt: whole(t.triggerAt),
    repeatSecs: whole(t.repeatSecs),
    zone: typeof t.zone === "string" && t.zone ? t.zone : null, /* only a repeat of whole days has one */
    enabled: t.enabled !== false,
  };
}

/* Whether a repeat follows the clock of a zone: a whole number of days, at least one (Recurrence.followsClock). */
export const followsClock = (repeatSecs) => {
  const secs = whole(repeatSecs);
  return secs >= 86400 && secs % 86400 === 0;
};

/* The body of POST /api/scheduler for a new task: the four things the daemon reads (a ScheduleDraft). The zone goes
 * only with a repeat that follows a clock: for any other task the daemon does not read it, and the time sent is
 * already the moment that was typed for. */
export function taskToDaemon({ downloadId, triggerAt, repeatSecs = 0, zone }) {
  const body = { downloadId, triggerAt, repeatSecs };
  if (followsClock(repeatSecs) && zone) body.zone = zone;
  return body;
}

/* ── What a task is for ───────────────────────────────────────────────────────────────────────────────────── */

/* The downloads worth scheduling: a paused one is resumed, a failed one is tried again. (A running download has
 * nothing to wait for, a finished one nothing to resume, and what resuming a queued one does is up to the
 * daemon's queue.) */
export const SCHEDULABLE_STATES = Object.freeze([State.PAUSED, State.FAILED]);

/* The repeats the form offers. The daemon takes any number of seconds, and a task made elsewhere may have
 * another one, which describeRepeat() still reads. */
export const REPEAT_CHOICES = Object.freeze([
  { secs: 0, label: "Once" },
  { secs: 86400, label: "Every day" },
  { secs: 604800, label: "Every week" },
]);

const REPEAT_UNITS = [
  [604800, "week"],
  [86400, "day"],
  [3600, "hour"],
  [60, "minute"],
  [1, "second"],
];

/* 0 -> "Once", 86400 -> "Every day", 7200 -> "Every 2 hours", 90 -> "Every 90 seconds". */
export function describeRepeat(secs) {
  const total = Math.floor(Number(secs));
  if (!(total > 0)) return "Once";
  const [size, name] = REPEAT_UNITS.find(([unit]) => total % unit === 0);
  const n = total / size;
  return n === 1 ? `Every ${name}` : `Every ${n} ${name}s`;
}

/* Where a task stands: waiting for its time, due (its time has come and the daemon has not looked yet, which
 * lasts a few seconds), or finished (it ran and, not repeating, switched itself off). */
export const Phase = Object.freeze({ WAITING: "waiting", DUE: "due", FINISHED: "finished" });

export function phaseOf(task, nowSecs) {
  if (!task.enabled) return Phase.FINISHED;
  return task.triggerAt > nowSecs ? Phase.WAITING : Phase.DUE;
}

/* Tasks that will still run first, soonest first; then the finished ones, the latest first. */
export function sortTasks(tasks) {
  return [...tasks].sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    const byTime = a.enabled ? a.triggerAt - b.triggerAt : b.triggerAt - a.triggerAt;
    return byTime || a.id - b.id;
  });
}

/* ── Checking a new task ──────────────────────────────────────────────────────────────────────────────────── */

/* What is wrong with the time of a task about to be created, as { field: "when" | "zone", message }, or null. `when` is
 * the text of the datetime-local input, read on the clocks of `zone`; `nowMs` is the time to measure "in the future"
 * against. */
export function validateWhen({ when, zone, nowMs }) {
  if (!isKnownZone(zone)) return { field: "zone", message: "Choose a time zone." };
  const time = resolveLocal(when, zone);
  if (time.kind === "skipped") return { field: "when", message: `That time does not exist in ${zone}: the clocks skip it.` };
  if (time.kind === "invalid") return { field: "when", message: when ? "That is not a valid date and time." : "Choose when to start it." };
  if (time.secs * 1000 <= nowMs) return { field: "when", message: "Choose a time in the future." };
  return null;
}

/* The first thing wrong with a task about to be created, as { field: "download" | "when" | "zone", message }, or null. */
export function validateTask({ downloadId, when, zone, nowMs }) {
  if (!Number.isInteger(downloadId)) return { field: "download", message: "Choose a download." };
  return validateWhen({ when, zone, nowMs });
}
