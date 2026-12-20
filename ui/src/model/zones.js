/* FluxDM — model/zones.js
 * Time zones, for the schedule. The daemon keeps a task that repeats every day (or every week) at the same time on
 * the clock of a zone, through the change to and from summer time (service/Recurrence), so the page has to say which
 * zone the time it sends was read in. A time is typed as the text of a datetime-local input ("2026-11-06T02:00"),
 * and resolveLocal() says what moment that is on the clocks of a zone.
 *
 * Only Intl is used, in the browser or in the test: the zone's own rules are the browser's, and the page does not carry
 * a copy of them. Two things about clocks make a typed time more than a sum:
 *   - when the clocks go forward, the hour they jump over never shows on them, and no moment has that time;
 *   - when they go back, the hour they repeat shows twice, and two moments have that time. The first is used, which is
 *     what the daemon does for a time that comes twice (java.time's ZonedDateTime.ofLocal). */

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

/* ── What the browser knows ───────────────────────────────────────────────────────────────────────────────── */

/* The zone this computer is set to, as a name the daemon knows ("Africa/Nairobi"); UTC when the browser will not say. */
export function browserZone() {
  try {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === "string" && zone ? zone : "UTC";
  } catch {
    return "UTC";
  }
}

const formatters = new Map();

/* The formatter for a zone; throws a RangeError for a name the browser does not know. Made once per zone: making one
 * costs far more than using one. */
function formatter(zone) {
  let found = formatters.get(zone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
    });
    formatters.set(zone, found);
  }
  return found;
}

export function isKnownZone(zone) {
  if (typeof zone !== "string" || !zone) return false;
  try {
    formatter(zone);
    return true;
  } catch {
    return false;
  }
}

/* The zones to choose from: everything the browser knows, UTC (which it leaves out), and `current`, which is the
 * zone of this computer and so is there even if the list lacks it. In name order. */
export function zoneChoices(current = browserZone()) {
  let known = [];
  try {
    known = Intl.supportedValuesOf("timeZone");
  } catch {
    /* a browser from before Intl.supportedValuesOf: the zone of this computer, and UTC, are what there is */
  }
  return [...new Set([...known, "UTC", current])].sort();
}

/* ── Clock readings ───────────────────────────────────────────────────────────────────────────────────────── */

/* The moment (epoch milliseconds) at which the UTC clock reads this, or null when it is not a real date and time (30
 * February, hour 24). Years before 100 are years, not 1900 + the year, as Date.UTC would make them. */
function utcMs(year, month, day, hour, minute, second) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  const real =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day &&
    date.getUTCHours() === hour && date.getUTCMinutes() === minute && date.getUTCSeconds() === second;
  return real ? date.getTime() : null;
}

/* What the clocks of `zone` read at the moment `ms`, as the numbers of a date and time. */
function readingAt(zone, ms) {
  const reading = {};
  for (const { type, value } of formatter(zone).formatToParts(new Date(ms))) reading[type] = Number(value);
  reading.hour %= 24; /* some engines write midnight as 24 */
  return reading;
}

/* The offset of `zone` from UTC at the moment `ms`, in milliseconds: what its clocks read, taken as UTC, minus `ms`. */
function offsetAt(zone, ms) {
  const second = Math.floor(ms / 1000) * 1000; /* the clocks are read to the second */
  const r = readingAt(zone, second);
  return utcMs(r.year, r.month, r.day, r.hour, r.minute, r.second) - second;
}

const pad = (n, width = 2) => String(n).padStart(width, "0");

/* The moment `ms` as the text of a datetime-local input on the clocks of `zone`, to the minute. */
export function wallClock(ms, zone) {
  const r = readingAt(zone, ms);
  return `${pad(r.year, 4)}-${pad(r.month)}-${pad(r.day)}T${pad(r.hour)}:${pad(r.minute)}`;
}

const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/* What a datetime-local text is on the clocks of `zone`:
 *   { kind: "ok", secs, repeated }  the moment, in epoch seconds; `repeated` when the clocks read this time twice, and
 *                                    then it is the first
 *   { kind: "skipped" }             no moment has this time: the clocks jump over it
 *   { kind: "invalid" }             empty, not a date and time (30 February), or a zone the browser does not know
 *
 * The offset of the zone is not known until the moment is, so the moments it can be are tried: a day before and a day
 * after the time (read as if it were UTC) the zone has the offsets the time can have, and a candidate stands if the
 * clocks of the zone read the time at it. That finds every moment as long as no more than one change of offset falls
 * in those two days: from 2000 to 2040 the least time between two changes of one zone is a week (Boa Vista, 2000). */
export function resolveLocal(text, zone) {
  const match = LOCAL_TIME.exec(text || "");
  if (!match || !isKnownZone(zone)) return { kind: "invalid" };
  const [year, month, day, hour, minute, second] = match.slice(1).map((part) => Number(part ?? 0)); /* seconds are optional */
  const wall = utcMs(year, month, day, hour, minute, second);
  if (wall === null) return { kind: "invalid" };

  const moments = [];
  for (const offset of new Set([offsetAt(zone, wall - DAY_MS), offsetAt(zone, wall + DAY_MS)])) {
    if (offsetAt(zone, wall - offset) === offset) moments.push(wall - offset);
  }
  if (moments.length === 0) return { kind: "skipped" };
  moments.sort((a, b) => a - b);
  return { kind: "ok", secs: moments[0] / 1000, repeated: moments.length > 1 };
}

/* A moment as the list shows it, in the user's language, on the clocks of `zone` (the browser's own when there is none,
 * or when the browser does not know it). */
export function formatWhen(epochSecs, zone) {
  const date = new Date(epochSecs * 1000);
  const style = { dateStyle: "medium", timeStyle: "short" };
  if (isKnownZone(zone)) return date.toLocaleString(undefined, { ...style, timeZone: zone });
  return date.toLocaleString(undefined, style);
}
