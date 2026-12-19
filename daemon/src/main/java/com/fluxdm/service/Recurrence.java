/* FluxDM — service/Recurrence.java
 * When a repeating schedule task runs next. Pure arithmetic: no clock, no database, no download.
 *
 * A task has a first run (the anchor) and a repeat in seconds. There are two kinds of repeat.
 *
 *   A whole number of days ("every day", "every week", "every 3 days") follows the wall clock of a time zone: the
 *   task runs at the hour and minute that the clock showed at the first run, whatever the clocks did in between.
 *   A task made for 02:00 runs at 02:00 before a daylight-saving change and at 02:00 after it, 23 or 25 hours
 *   later, not at 01:00 or 03:00. When the clock never shows that time (it jumps from 02:00 to 03:00) the task
 *   runs later by the length of the jump, that once; the next day it is at 02:00 again.
 *
 *   Any other repeat ("every 90 minutes") is a stretch of real time, and runs that many seconds apart.
 *
 * Both are counted from the anchor, never from the moment the last run happened: the daemon looks every ten
 * seconds, so a task that was set again a fixed time after each look would slide by up to ten seconds a run, and
 * across a daylight-saving change would stay an hour off for good. Counting from the anchor, a run that was late
 * leaves the next one where it was. Runs that were missed (the daemon was off) are not made up: the next run is the
 * first one after the time asked about, so a daemon that wakes after a week does one run, not seven. */
package com.fluxdm.service;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;

public final class Recurrence {

    private Recurrence() {}

    public static final long DAY_SECS = 86_400L;

    /** The most runs that are tried before giving up. A day's run is found within four, because a zone's offset
     *  never changes by more than a day; the rest is a guard against a rule that does not behave. */
    private static final int MOST_TRIES = 16;

    /** True when a repeat of this many seconds is a whole number of days, so that it follows the clock of a zone. */
    public static boolean followsClock(long repeatSecs) {
        return repeatSecs >= DAY_SECS && repeatSecs % DAY_SECS == 0;
    }

    /**
     * The first run of the series that is strictly after {@code after} (epoch seconds).
     *
     * @param anchor      the first run of the series, epoch seconds
     * @param repeatSecs  the repeat, above 0
     * @param zone        the zone whose wall clock a repeat of whole days follows; not used by another repeat
     * @param after       the moment the answer must come after: the time of the look, or of the run that just ended
     */
    public static long nextAfter(long anchor, long repeatSecs, ZoneId zone, long after) {
        if (repeatSecs <= 0) throw new IllegalArgumentException("a task that does not repeat has no next run");
        if (after < anchor) return anchor;                           /* the series has not begun */

        long periods = Math.floorDiv(after - anchor, repeatSecs);    /* whole repeats of real time since the anchor */
        if (!followsClock(repeatSecs)) {
            return Math.addExact(anchor, Math.multiplyExact(periods + 1, repeatSecs));
        }

        long days = repeatSecs / DAY_SECS;
        LocalDateTime first = LocalDateTime.ofInstant(Instant.ofEpochSecond(anchor), zone);
        /* The k-th run is `first` plus k repeats on the clock; the clock and real time differ by the zone's offsets,
         * a few hours at most, so start one repeat early and walk forward to the first one that is late enough. */
        long k = Math.max(0, periods - 1);
        for (int tries = 0; tries < MOST_TRIES; tries++, k++) {
            long run = at(first.plusDays(Math.multiplyExact(k, days)), zone);
            if (run > after) return run;
        }
        throw new IllegalStateException("no run of the schedule was found after " + after + " in " + zone);
    }

    /** A time on the wall clock of a zone as epoch seconds. A time the clock repeats (it is set back) is taken at its
     *  first showing; a time it skips (it is set forward) is taken as later by the length of the skip. */
    static long at(LocalDateTime local, ZoneId zone) {
        return ZonedDateTime.ofLocal(local, zone, null).toEpochSecond();
    }
}
