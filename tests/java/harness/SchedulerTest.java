/* FluxDM — tests/java/harness/SchedulerTest.java
 * The schedule tasks: when a repeat runs next (service/Recurrence), what a client may ask for, and what the
 * SchedulerService does at each look. The download that a task resumes is a stand-in that says what the test tells
 * it to, so the cases are exact and fast; the real thing, with a core, is in DownloadServiceTest and DaemonE2ETest.
 *
 * The expected times of the daylight-saving cases are written out in UTC. They were worked out with another
 * implementation of the time zone rules (Python's zoneinfo), not with the code under test. */
package harness;

import com.fluxdm.model.Download;
import com.fluxdm.model.ScheduleDraft;
import com.fluxdm.model.ScheduleTask;
import com.fluxdm.service.DownloadException;
import com.fluxdm.service.DownloadException.Kind;
import com.fluxdm.service.DownloadService;
import com.fluxdm.service.Recurrence;
import com.fluxdm.service.SchedulerService;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.zone.ZoneOffsetTransition;
import java.time.zone.ZoneRules;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Random;
import java.util.TreeSet;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.LongConsumer;

import static com.fluxdm.service.DownloadService.STATUS_DONE;
import static com.fluxdm.service.DownloadService.STATUS_PAUSED;
import static com.fluxdm.service.DownloadService.STATUS_RUNNING;

public class SchedulerTest {

    static final long DAY = Recurrence.DAY_SECS;
    static final ZoneId NEW_YORK = ZoneId.of("America/New_York");
    static final ZoneId LONDON   = ZoneId.of("Europe/London");
    static final ZoneId SYDNEY   = ZoneId.of("Australia/Sydney");

    static long utc(String iso) { return Instant.parse(iso).getEpochSecond(); }

    static Kind kindOf(Runnable r) {
        try { r.run(); return null; }
        catch (DownloadException e) { return e.kind(); }
    }

    /** What the daemon says when it refuses, or null when it does not. */
    static String messageOf(Runnable r) {
        try { r.run(); return null; }
        catch (DownloadException e) { return e.getMessage(); }
    }

    /** The download service as the scheduler sees it: it resumes what it is told is there, and says what it is told to. */
    static final class FakeDownloads extends DownloadService {
        final Map<Long, Integer> statuses = new ConcurrentHashMap<>();        /* id -> status; no entry: no such download */
        final List<Long> resumed = new CopyOnWriteArrayList<>();
        volatile LongConsumer beforeResume = id -> { };                       /* may throw, or act as the user would */

        FakeDownloads() { super(null, null, null, null, false); }

        @Override public Optional<Download> findById(long id) {
            Integer status = statuses.get(id);
            if (status == null) return Optional.empty();
            Download d = new Download();
            d.setId(id);
            d.setStatus(status);
            return Optional.of(d);
        }

        @Override public Download resume(long id) {
            resumed.add(id);
            beforeResume.accept(id);
            Integer status = statuses.get(id);
            if (status == null) throw DownloadException.notFound(id);
            if (status == STATUS_DONE) throw DownloadException.conflict("download " + id + " is already complete");
            Download d = new Download();
            d.setId(id);
            d.setStatus(STATUS_RUNNING);
            return d;
        }
    }

    static final class Rig {
        final FakeDownloads downloads = new FakeDownloads();
        final MemSchedules  schedules = new MemSchedules();
        final SchedulerService sched  = new SchedulerService(schedules, downloads);

        Rig() {
            downloads.statuses.put(5L, STATUS_PAUSED);
            downloads.statuses.put(6L, STATUS_DONE);
            downloads.statuses.put(7L, STATUS_RUNNING);
        }

        ScheduleTask create(long downloadId, long at, Long repeat, String zone) {
            return sched.create(new ScheduleDraft(downloadId, at, repeat, zone));
        }
        ScheduleTask row(ScheduleTask t) { return schedules.get(t.getId()); }
    }

    public static void main(String[] args) {
        System.out.println("\n FluxDM — schedule tasks: repeats, requests and the daemon's looks");

        whichRepeatsFollowTheClock();
        wholeDaysAcrossClockChanges();
        awkwardZones();
        repeatsOfRealTime();
        everyZoneAgainstAnOracle();
        validation();
        looks();
        aYearOfDays();
        endings();
        deletedMeanwhile();
        rowsFromBefore();
        realigning();

        System.exit(T.finish("SchedulerTest"));
    }

    /* ─────────────────────────────────────────────────────────────────── */

    static void whichRepeatsFollowTheClock() {
        T.section("Which repeats follow the clock of a zone");
        T.eq(true,  Recurrence.followsClock(DAY),          "every day does");
        T.eq(true,  Recurrence.followsClock(7 * DAY),      "every week does");
        T.eq(true,  Recurrence.followsClock(3 * DAY),      "every 3 days does");
        T.eq(false, Recurrence.followsClock(DAY + 3600),   "every 25 hours is a stretch of real time");
        T.eq(false, Recurrence.followsClock(DAY - 1),      "so is just under a day");
        T.eq(false, Recurrence.followsClock(3600),         "every hour is");
        T.eq(false, Recurrence.followsClock(0),            "a task that runs once does not repeat");
        T.eq(false, Recurrence.followsClock(-DAY),         "a negative repeat is nothing");
        T.eq(DownloadException.Kind.BAD_REQUEST, kindOf(() -> { throw DownloadException.badRequest("x"); }), "(the helper that reads a refusal works)");
        boolean threw = false;
        try { Recurrence.nextAfter(1000, 0, NEW_YORK, 5); } catch (IllegalArgumentException e) { threw = true; }
        T.ok(threw, "a task that does not repeat has no next run: asking is an error");
    }

    /** The series starts at expected[0]; each later entry is the first run after the one before. */
    static void series(String title, ZoneId zone, long repeat, String... expected) {
        long anchor = utc(expected[0]);
        long previous = anchor;
        boolean allRight = true;
        StringBuilder wrong = new StringBuilder();
        for (int i = 1; i < expected.length; i++) {
            long want = utc(expected[i]);
            long got = Recurrence.nextAfter(anchor, repeat, zone, previous);
            long late = Recurrence.nextAfter(anchor, repeat, zone, previous + 7);          /* looked at 7 seconds late */
            long later = Recurrence.nextAfter(anchor, repeat, zone, previous + 3599);      /* and almost an hour late */
            if (got != want || late != want || later != want) {
                allRight = false;
                wrong.append("\n       run ").append(i).append(": expected ").append(expected[i]).append(", got ")
                     .append(Instant.ofEpochSecond(got)).append(" / ").append(Instant.ofEpochSecond(late)).append(" / ")
                     .append(Instant.ofEpochSecond(later));
            }
            previous = want;
        }
        T.ok(allRight, title + (allRight ? "" : wrong));
    }

    static void wholeDaysAcrossClockChanges() {
        T.section("Every day at the same clock time, across a clock change");
        series("New York, 02:30, the clocks go forward (Mar 8): the skipped 02:30 runs at 03:30, then it is 02:30 again",
               NEW_YORK, DAY,
               "2026-03-06T07:30:00Z", "2026-03-07T07:30:00Z", "2026-03-08T07:30:00Z", "2026-03-09T06:30:00Z", "2026-03-10T06:30:00Z", "2026-03-11T06:30:00Z");
        series("New York, 02:30, the clocks go back (Nov 1): the day is 25 hours long and 02:30 comes once",
               NEW_YORK, DAY,
               "2026-10-30T06:30:00Z", "2026-10-31T06:30:00Z", "2026-11-01T07:30:00Z", "2026-11-02T07:30:00Z", "2026-11-03T07:30:00Z");
        series("New York, 01:30, which the clocks show twice on Nov 1: it runs at the first, and not at the second",
               NEW_YORK, DAY,
               "2026-10-30T05:30:00Z", "2026-10-31T05:30:00Z", "2026-11-01T05:30:00Z", "2026-11-02T06:30:00Z", "2026-11-03T06:30:00Z");
        series("New York, every week on Monday at 09:00 across the change: 6 days 23 hours later, then 7 days",
               NEW_YORK, 7 * DAY,
               "2026-03-02T14:00:00Z", "2026-03-09T13:00:00Z", "2026-03-16T13:00:00Z", "2026-03-23T13:00:00Z");
        series("New York, every 3 days at 02:30 across the change",
               NEW_YORK, 3 * DAY,
               "2026-03-06T07:30:00Z", "2026-03-09T06:30:00Z", "2026-03-12T06:30:00Z", "2026-03-15T06:30:00Z");
        series("London, 01:30, the clocks go forward (Mar 29): there is no 01:30, it runs at 02:30 BST",
               LONDON, DAY,
               "2026-03-27T01:30:00Z", "2026-03-28T01:30:00Z", "2026-03-29T01:30:00Z", "2026-03-30T00:30:00Z", "2026-03-31T00:30:00Z");
        series("London, 01:30, the clocks go back (Oct 25): 01:30 is shown twice, it runs at the first",
               LONDON, DAY,
               "2026-10-23T00:30:00Z", "2026-10-24T00:30:00Z", "2026-10-25T00:30:00Z", "2026-10-26T01:30:00Z", "2026-10-27T01:30:00Z");
        series("Sydney (the other hemisphere), 02:30, the clocks go back (Apr 5): 02:30 is shown twice, it runs at the first",
               SYDNEY, DAY,
               "2026-04-02T15:30:00Z", "2026-04-03T15:30:00Z", "2026-04-04T15:30:00Z", "2026-04-05T16:30:00Z", "2026-04-06T16:30:00Z");
        series("Sydney, 02:30, the clocks go forward (Oct 4): 02:30 does not exist that day and runs at 03:30",
               SYDNEY, DAY,
               "2026-10-01T16:30:00Z", "2026-10-02T16:30:00Z", "2026-10-03T16:30:00Z", "2026-10-04T15:30:00Z", "2026-10-05T15:30:00Z");

        /* After a stretch in which nothing ran, the next run is the first one after the look, not the first one missed. */
        long anchor = utc("2026-03-06T07:30:00Z");
        T.eq(utc("2026-03-12T06:30:00Z"), Recurrence.nextAfter(anchor, DAY, NEW_YORK, anchor + 5 * DAY + 3 * 3600),
             "after 5 days off, one run is next (the 12th at 02:30), not the ones that were missed");
        T.eq(utc("2027-03-07T07:30:00Z"), Recurrence.nextAfter(anchor, DAY, NEW_YORK, utc("2027-03-06T12:00:00Z")),
             "after a year off, the next run is the first 02:30 after the look");
        T.eq(anchor, Recurrence.nextAfter(anchor, DAY, NEW_YORK, anchor - 5000), "a look before the first run: the first run is next");
        T.eq(anchor, Recurrence.nextAfter(anchor, DAY, NEW_YORK, anchor - 1), "...even one second before");
        T.eq(anchor + DAY, Recurrence.nextAfter(anchor, DAY, NEW_YORK, anchor), "at the first run, the second is next");
        T.eq(utc("2026-03-08T07:30:00Z"), Recurrence.nextAfter(utc("2026-03-08T07:30:00Z") - DAY, DAY, NEW_YORK, utc("2026-03-08T07:30:00Z") - 1),
             "a look one second before a run: that run");
    }

    static void awkwardZones() {
        T.section("Zones with awkward rules");
        series("Nairobi has no daylight saving: exactly 24 hours apart",
               ZoneId.of("Africa/Nairobi"), DAY,
               "2026-03-05T23:00:00Z", "2026-03-06T23:00:00Z", "2026-03-07T23:00:00Z");
        series("Kolkata (+05:30), 23:45",
               ZoneId.of("Asia/Kolkata"), DAY,
               "2026-03-06T18:15:00Z", "2026-03-07T18:15:00Z", "2026-03-08T18:15:00Z");
        series("Lord Howe, whose clocks move by 30 minutes: 02:15 is skipped on Oct 4 and runs at 02:45 (+11)",
               ZoneId.of("Australia/Lord_Howe"), DAY,
               "2026-10-01T15:45:00Z", "2026-10-02T15:45:00Z", "2026-10-03T15:45:00Z", "2026-10-04T15:15:00Z");
        series("Lord Howe, 01:45 is shown twice on Apr 5 (30 minutes back) and runs at the first",
               ZoneId.of("Australia/Lord_Howe"), DAY,
               "2026-04-02T14:45:00Z", "2026-04-03T14:45:00Z", "2026-04-04T14:45:00Z", "2026-04-05T15:15:00Z");
        series("São Paulo in 2018, where the clocks went forward at midnight: 00:30 on Nov 4 does not exist",
               ZoneId.of("America/Sao_Paulo"), DAY,
               "2018-11-02T03:30:00Z", "2018-11-03T03:30:00Z", "2018-11-04T03:30:00Z", "2018-11-05T02:30:00Z");
        /* Samoa skipped the whole of Dec 30, 2011. Two runs of the series fall on the same moment; it counts once. */
        series("Samoa in 2011, which skipped a whole day (Dec 30): 10:00 on the 30th is the same moment as on the 31st, and runs once",
               ZoneId.of("Pacific/Apia"), DAY,
               "2011-12-28T20:00:00Z", "2011-12-29T20:00:00Z", "2011-12-30T20:00:00Z", "2011-12-31T20:00:00Z");
        series("A fixed offset (+03:00) is a zone with no changes",
               ZoneId.of("+03:00"), DAY,
               "2026-03-05T23:00:00Z", "2026-03-06T23:00:00Z", "2026-03-07T23:00:00Z");
        series("UTC",
               ZoneOffset.UTC, DAY,
               "2026-03-05T23:00:00Z", "2026-03-06T23:00:00Z", "2026-03-07T23:00:00Z");
    }

    static void repeatsOfRealTime() {
        T.section("Repeats that are a stretch of real time");
        long anchor = utc("2026-03-07T23:00:00Z");           /* 18:00 in New York, the evening before the clocks go forward */
        long every6h = 6 * 3600;
        T.eq(anchor + every6h, Recurrence.nextAfter(anchor, every6h, NEW_YORK, anchor), "every 6 hours: 6 hours later");
        T.eq(anchor + 2 * every6h, Recurrence.nextAfter(anchor, every6h, NEW_YORK, anchor + every6h), "...and again");
        T.eq(Recurrence.nextAfter(anchor, every6h, NEW_YORK, anchor + 100_000), Recurrence.nextAfter(anchor, every6h, SYDNEY, anchor + 100_000),
             "the zone does not matter to it");
        T.eq(anchor + 3 * every6h, Recurrence.nextAfter(anchor, every6h, NEW_YORK, anchor + 2 * every6h + 7),
             "looked at 7 seconds late, it is still on the grid (nothing slides)");
        T.eq(anchor + 5 * every6h, Recurrence.nextAfter(anchor, every6h, NEW_YORK, anchor + 4 * every6h + 3599),
             "...and 59 minutes late");
        long every90m = 5400;
        T.eq(anchor + 33 * every90m, Recurrence.nextAfter(anchor, every90m, NEW_YORK, anchor + 32 * every90m + 1), "every 90 minutes, far from the first run");
        T.eq(anchor + 36 * 3600, Recurrence.nextAfter(anchor, 36 * 3600, NEW_YORK, anchor + 1), "every 36 hours is 36 hours of real time, not a day and a half on the clock");
        T.eq(anchor + 60, Recurrence.nextAfter(anchor, 60, NEW_YORK, anchor), "every minute");
        T.eq(anchor, Recurrence.nextAfter(anchor, 60, NEW_YORK, anchor - 1), "a look before the first run: the first run is next");
        long far = 253_402_300_799L;                                       /* the last second of year 9999 */
        T.ok(Recurrence.nextAfter(far - 5 * every6h, every6h, NEW_YORK, far - 5) > far - 5, "at the end of the calendar (year 9999) a repeat of hours does not overflow");
        T.ok(Recurrence.nextAfter(far - 10 * DAY, DAY, NEW_YORK, far - 5) > far - 5, "...nor does a repeat of days, which goes into year 10000");
        boolean overflow = false;
        try { Recurrence.nextAfter(1, 60, NEW_YORK, Long.MAX_VALUE - 1); } catch (ArithmeticException e) { overflow = true; }
        T.ok(overflow, "a look at a time no clock reaches fails loudly instead of wrapping around");
    }

    /* ─────────────────────────────────────────────────────────────────── */

    /** What the arithmetic must equal, worked out the plain way: every run from the first, one by one. */
    static long oracle(long anchor, long repeat, ZoneId zone, long after) {
        if (after < anchor) return anchor;
        long days = repeat / DAY;
        LocalDateTime first = LocalDateTime.ofInstant(Instant.ofEpochSecond(anchor), zone);
        for (long k = 0; ; k++) {
            long run = ZonedDateTime.ofLocal(first.plusDays(k * days), zone, null).toEpochSecond();
            if (run > after) return run;
        }
    }

    static void everyZoneAgainstAnOracle() {
        T.section("Every time zone the JDK has, against the plain way of counting");
        long[] deltas = { -1, 0, 1, 3599, 3600, 86399, 86400, 90000, 172800, 7 * 86400 - 1, 7 * 86400 + 3600, 45 * 86400 + 7, 120 * 86400 + 13 };
        long[] repeats = { DAY, 2 * DAY, 7 * DAY };
        long cases = 0, wrong = 0, notAfter = 0;
        String firstWrong = null;
        int zones = 0, withChanges = 0;
        Instant from = Instant.parse("2025-06-01T00:00:00Z"), until = Instant.parse("2028-01-01T00:00:00Z");

        for (String id : new TreeSet<>(ZoneId.getAvailableZoneIds())) {
            ZoneId zone = ZoneId.of(id);
            ZoneRules rules = zone.getRules();
            List<Long> anchors = new ArrayList<>(List.of(utc("2026-01-15T03:07:00Z"), utc("2026-06-30T23:59:59Z"), utc("2025-12-31T21:00:00Z")));
            boolean changes = false;
            for (Instant t = from; ; ) {                                   /* around every change of offset in 2025-2027 */
                ZoneOffsetTransition tr = rules.nextTransition(t);
                if (tr == null || tr.getInstant().isAfter(until)) break;
                long at = tr.toEpochSecond();
                anchors.add(at - 30 * 3600); anchors.add(at); anchors.add(at + 4000);
                changes = true;
                t = tr.getInstant().plusSeconds(1);
            }
            zones++;
            if (changes) withChanges++;
            for (long anchor : anchors)
                for (long repeat : repeats)
                    for (long delta : deltas) {
                        long after = anchor + delta;
                        long want = oracle(anchor, repeat, zone, after);
                        long got = Recurrence.nextAfter(anchor, repeat, zone, after);
                        cases++;
                        if (got <= after && after >= anchor) notAfter++;
                        if (got != want) {
                            wrong++;
                            if (firstWrong == null) firstWrong = id + " anchor " + Instant.ofEpochSecond(anchor) + " repeat " + repeat / DAY + "d after " + Instant.ofEpochSecond(after)
                                                             + ": got " + Instant.ofEpochSecond(got) + ", expected " + Instant.ofEpochSecond(want);
                        }
                    }
        }
        T.ok(zones > 400 && withChanges > 100, zones + " zones, " + withChanges + " of them with a change of offset in 2025-2027");
        T.ok(wrong == 0, cases + " cases (first runs around every clock change, repeats of 1, 2 and 7 days): " + wrong + " differ from the plain count"
                         + (firstWrong == null ? "" : "\n       first: " + firstWrong));
        T.eq(0L, notAfter, "no answer is at or before the time it was asked about");

        Random random = new Random(20261219L);
        List<String> ids = new ArrayList<>(new TreeSet<>(ZoneId.getAvailableZoneIds()));
        long randomCases = 20_000, randomWrong = 0;
        for (long i = 0; i < randomCases; i++) {
            ZoneId zone = ZoneId.of(ids.get(random.nextInt(ids.size())));
            long anchor = utc("2000-01-01T00:00:00Z") + (long) (random.nextDouble() * 40 * 365 * DAY);
            long repeat = (1 + random.nextInt(10)) * DAY;
            long after = anchor + (long) (random.nextDouble() * 400 * DAY) - 2 * DAY;
            if (Recurrence.nextAfter(anchor, repeat, zone, after) != oracle(anchor, repeat, zone, after)) randomWrong++;
        }
        T.ok(randomWrong == 0, randomCases + " random cases from 2000 to 2040, repeats of 1 to 10 days: " + randomWrong + " differ");
    }

    /* ─────────────────────────────────────────────────────────────────── */

    static void validation() {
        T.section("What a client may ask for");
        Rig r = new Rig();
        long at = utc("2026-12-25T12:00:00Z");

        ScheduleTask once = r.create(5, at, null, null);
        T.ok(once.getId() != null, "a task is made and given an id");
        T.eq(at, once.getTriggerAt(), "it runs next at the time asked for");
        T.eq(at, once.getAnchorAt(), "which is also where its series starts");
        T.eq(0L, once.getRepeatSecs(), "no repeat means 0");
        T.eq(true, once.getEnabled(), "it is on");
        T.eq(null, once.getZone(), "a task that runs once has no zone");
        T.eq(1L, r.schedules.count(), "and it is stored");

        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.sched.create(null)), "no body is refused");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.create(0, at, null, null)),  "download 0 is refused");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.create(-3, at, null, null)), "a negative download id is refused");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.sched.create(new ScheduleDraft(null, at, null, null))), "no download is refused");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.sched.create(new ScheduleDraft(5L, null, null, null))), "no time is refused");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.create(5, 0, null, null)), "time 0 is refused");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.create(5, -86400, null, null)), "a negative time is refused");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.create(5, SchedulerService.MAX_TIME + 1, null, null)), "a time past year 9999 is refused");
        T.eq(null, kindOf(() -> r.create(5, SchedulerService.MAX_TIME, null, null)), "the last second of year 9999 is allowed");
        T.eq(null, kindOf(() -> r.create(5, 1, null, null)), "a time in the past is allowed: the task runs at the next look");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.create(5, at, -60L, null)), "a negative repeat is refused");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.create(5, at, 1L, null)), "a repeat of a second is refused: the daemon looks every ten");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.create(5, at, SchedulerService.MIN_REPEAT_SECS - 1, null)), "59 seconds is refused");
        T.eq(null, kindOf(() -> r.create(5, at, SchedulerService.MIN_REPEAT_SECS, null)), "a minute is the shortest repeat");
        T.eq(null, kindOf(() -> r.create(5, at, SchedulerService.MAX_REPEAT_SECS, "UTC")), "366 days is the longest");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.create(5, at, SchedulerService.MAX_REPEAT_SECS + 1, null)), "longer is refused");

        ScheduleTask hourly = r.create(5, at, 3600L, "Africa/Nairobi");
        T.eq(null, hourly.getZone(), "a repeat of hours does not depend on a zone, so none is kept");
        T.eq(null, kindOf(() -> r.create(5, at, null, "Mars/Olympus_Mons")), "a task that runs once is not refused for a zone it does not use");
        T.eq(null, kindOf(() -> r.create(5, at, 3600L, "not a zone at all")), "...nor is a repeat of hours");

        ScheduleTask daily = r.create(5, at, DAY, "Africa/Nairobi");
        T.eq("Africa/Nairobi", daily.getZone(), "a repeat of days keeps its zone");
        T.eq("Africa/Nairobi", r.create(5, at, DAY, "  Africa/Nairobi  ").getZone(), "...read without the spaces around it");
        T.eq("+03:00", r.create(5, at, DAY, "+03:00").getZone(), "an offset is a zone too");
        T.eq("UTC", r.create(5, at, 7 * DAY, "UTC").getZone(), "UTC too");
        T.eq(ZoneId.systemDefault().getId(), r.create(5, at, DAY, null).getZone(), "no zone means the daemon's own, and it is kept");
        T.eq(ZoneId.systemDefault().getId(), r.create(5, at, DAY, "   ").getZone(), "so does a blank one");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.create(5, at, DAY, "Mars/Olympus_Mons")), "a zone that does not exist is refused for a daily repeat");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.create(5, at, DAY, "africa/nairobi")), "zone names are exact: the wrong case is refused");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.create(5, at, DAY, "x".repeat(65))), "a zone name over 64 characters is refused");
        T.ok(String.valueOf(messageOf(() -> r.create(5, at, DAY, "x".repeat(65)))).contains("zone is too long (at most 64 characters)"),
             "...as too long, without reading it as a zone or repeating it back");
        T.ok(!String.valueOf(messageOf(() -> r.create(5, at, DAY, "x".repeat(65)))).contains("xxxxxxxx"),
             "...and the refusal does not carry the name it was given");
        T.ok(String.valueOf(messageOf(() -> r.create(5, at, DAY, "x".repeat(64)))).contains("zone is not a time zone this daemon knows"),
             "a name of 64 characters is read, and is refused for what it is: not a zone");
        T.ok(String.valueOf(messageOf(() -> r.create(5, at, DAY, "  " + "x".repeat(64) + "  "))).contains("not a time zone"),
             "the limit is on the name, not on the spaces round it");
        T.eq("Africa/Nairobi", r.create(5, at, DAY, "Africa/Nairobi\n").getZone(), "a line break after the name is read as space around it");
        T.eq(Kind.BAD_REQUEST, kindOf(() -> r.create(5, at, DAY, "Africa/\nNairobi")), "a line break inside it is refused");

        T.eq(Kind.NOT_FOUND, kindOf(() -> r.create(404, at, null, null)), "a download that is not there: 404");
        T.eq(Kind.CONFLICT, kindOf(() -> r.create(6, at, null, null)), "a download that is complete has nothing to start: 409");
        T.eq(null, kindOf(() -> r.create(7, at, null, null)), "a download that is running may be scheduled (resuming it later is harmless)");

        long before = r.schedules.count();
        kindOf(() -> r.create(404, at, null, null));
        kindOf(() -> r.create(5, at, DAY, "nowhere"));
        T.eq(before, r.schedules.count(), "a refused request leaves nothing behind");
        T.eq(true, r.sched.getAll().size() == before, "getAll lists what is stored");

        r.sched.delete(once.getId());
        T.eq(null, r.schedules.get(once.getId()), "a task is deleted");
        r.sched.delete(123456);
        T.ok(true, "deleting one that is not there is not an error");
    }

    /* ─────────────────────────────────────────────────────────────────── */

    static void looks() {
        T.section("At each look");
        Rig r = new Rig();
        long anchor = utc("2026-03-06T07:30:00Z");                         /* 02:30 in New York */

        ScheduleTask daily = r.create(5, anchor, DAY, "America/New_York");
        r.sched.tick(anchor - 10);
        T.eq(0, r.downloads.resumed.size(), "before its time nothing is resumed");
        T.eq(anchor, r.row(daily).getTriggerAt(), "...and nothing is changed");

        r.sched.tick(anchor + 4);                                          /* the daemon looks every 10 seconds: 4 late */
        T.eq(List.of(5L), r.downloads.resumed, "at its time the download is resumed");
        T.eq(utc("2026-03-07T07:30:00Z"), r.row(daily).getTriggerAt(), "the next run is tomorrow at 02:30, not 24 hours and 4 seconds after the look");
        T.eq(anchor, r.row(daily).getAnchorAt(), "the start of the series is kept");
        T.eq(true, r.row(daily).getEnabled(), "it stays on");

        r.sched.tick(anchor + 8);
        T.eq(1, r.downloads.resumed.size(), "another look in the same minute does not run it twice");

        r.sched.tick(utc("2026-03-07T07:30:09Z"));
        T.eq(utc("2026-03-08T07:30:00Z"), r.row(daily).getTriggerAt(), "the day before the change: the next run is the skipped 02:30, at 03:30");
        r.sched.tick(utc("2026-03-08T07:30:09Z"));
        T.eq(utc("2026-03-09T06:30:00Z"), r.row(daily).getTriggerAt(), "after it, the next run is 02:30 again (23 hours later)");
        T.eq(3, r.downloads.resumed.size(), "three runs so far");
        T.eq(LocalTime.of(2, 30), ZonedDateTime.ofInstant(Instant.ofEpochSecond(r.row(daily).getTriggerAt()), NEW_YORK).toLocalTime(),
             "and that is 02:30 on the clock in New York");

        /* A daemon that was off for days runs the task once when it starts, and then keeps to its hour. */
        r.sched.tick(utc("2026-03-14T20:00:00Z"));
        T.eq(4, r.downloads.resumed.size(), "off for five days: one run, not five");
        T.eq(utc("2026-03-15T06:30:00Z"), r.row(daily).getTriggerAt(), "and the next one is the next 02:30");

        /* Every 90 minutes does not follow a clock and does not slide either. */
        Rig q = new Rig();
        long start = utc("2026-03-07T23:00:00Z");
        ScheduleTask often = q.create(5, start, 5400L, null);
        long expected = start;
        boolean onGrid = true;
        for (int i = 1; i <= 200; i++) {
            q.sched.tick(expected + 7);                                    /* each look 7 seconds late */
            expected += 5400;
            if (q.row(often).getTriggerAt() != expected) onGrid = false;
        }
        T.ok(onGrid, "every 90 minutes for 200 runs, each noticed 7 seconds late: always exactly 90 minutes after the one before");
        T.eq(200, q.downloads.resumed.size(), "...and 200 runs");

        /* A task that runs once. */
        Rig o = new Rig();
        ScheduleTask once = o.create(5, 1000, null, null);
        o.sched.tick(999);
        T.eq(0, o.downloads.resumed.size(), "a task that runs once waits for its time");
        o.sched.tick(1000);
        T.eq(1, o.downloads.resumed.size(), "it runs at its time");
        T.eq(false, o.row(once).getEnabled(), "and switches itself off");
        T.eq(1000L, o.row(once).getTriggerAt(), "keeping the time it ran for");
        o.sched.tick(5000);
        T.eq(1, o.downloads.resumed.size(), "it does not run again");
        T.eq(1, o.sched.getAll().size(), "it is still listed");

        Rig n = new Rig();
        n.create(5, 4_000_000_000L, null, null);
        n.sched.tick();
        T.eq(0, n.downloads.resumed.size(), "tick() with the real clock leaves a task of the year 2096 alone");
        n.create(5, 1, null, null);
        n.sched.tick();
        T.eq(1, n.downloads.resumed.size(), "...and runs one whose time has long passed");
    }

    static void aYearOfDays() {
        T.section("A year of daily runs");
        for (ZoneId zone : List.of(NEW_YORK, LONDON, SYDNEY, ZoneId.of("Africa/Nairobi"), ZoneId.of("Australia/Lord_Howe"))) {
            Rig r = new Rig();
            LocalTime clock = LocalTime.of(2, 30);
            long anchor = ZonedDateTime.of(LocalDateTime.of(2026, 1, 1, 2, 30), zone).toEpochSecond();
            ScheduleTask task = r.create(5, anchor, DAY, zone.getId());
            int offClock = 0, runs = 0, wrongDelay = 0;
            long previous = anchor;
            for (int day = 0; day < 365; day++) {
                long due = r.row(task).getTriggerAt();
                r.sched.tick(due + 3 + (day % 7));                         /* noticed a few seconds late, a different few each day */
                runs++;
                long next = r.row(task).getTriggerAt();
                LocalTime shown = ZonedDateTime.ofInstant(Instant.ofEpochSecond(next), zone).toLocalTime();
                if (!shown.equals(clock)) offClock++;
                long gap = next - due;
                if (gap < DAY - 3600 || gap > DAY + 3600) wrongDelay++;     /* a day, or 23 or 25 hours (Lord Howe: 23.5 or 24.5) */
                previous = next;
            }
            int expectedOff = skippedDays(zone, clock, anchor, 365);
            T.eq(runs, r.downloads.resumed.size(), zone + ": 365 runs, one a day");
            T.ok(offClock == expectedOff, zone + ": every run is at 02:30 on the clock except the " + expectedOff + " day(s) when the clock skips it (" + offClock + " were)");
            T.eq(0, wrongDelay, zone + ": runs are 23 to 25 hours apart, never more or less");
        }
    }

    /** How many of the days from the first run have no such time on the clock: counted from the zone's own rules. */
    static int skippedDays(ZoneId zone, LocalTime clock, long anchor, int days) {
        LocalDateTime day = LocalDateTime.ofInstant(Instant.ofEpochSecond(anchor), zone).toLocalDate().atTime(clock);
        int skipped = 0;
        for (int i = 1; i <= days; i++) {
            LocalDateTime candidate = day.plusDays(i);
            if (zone.getRules().getValidOffsets(candidate).isEmpty()) skipped++;
        }
        return skipped;
    }

    /* ─────────────────────────────────────────────────────────────────── */

    static void endings() {
        T.section("When a task has nothing left to do, or cannot run yet");
        Rig r = new Rig();
        long at = 5000;

        ScheduleTask gone = r.create(5, at, DAY, "UTC");
        r.downloads.statuses.remove(5L);                                   /* the user removed the download */
        r.sched.tick(at + 1);
        T.eq(false, r.row(gone).getEnabled(), "a repeating task whose download is gone ends (it used to repeat for ever)");
        T.eq(1, r.downloads.resumed.size(), "it was tried once");
        r.sched.tick(at + 2 * DAY);
        T.eq(1, r.downloads.resumed.size(), "and is not tried again");

        Rig c = new Rig();
        c.downloads.statuses.put(5L, STATUS_PAUSED);
        ScheduleTask complete = c.create(5, at, 7 * DAY, "UTC");
        c.downloads.statuses.put(5L, STATUS_DONE);                         /* the download finished some other way */
        c.sched.tick(at + 1);
        T.eq(false, c.row(complete).getEnabled(), "a task whose download is complete ends: there is nothing to resume");

        Rig u = new Rig();
        ScheduleTask waits = u.create(5, at, DAY, "UTC");
        u.downloads.beforeResume = id -> { throw DownloadException.unavailable("fluxdm-core is not running"); };
        u.sched.tick(at + 1);
        T.eq(true, u.row(waits).getEnabled(), "while the core is away the task is kept");
        T.eq(at, u.row(waits).getTriggerAt(), "...and keeps its time, so that it is tried at the next look");
        u.downloads.beforeResume = id -> { };
        u.sched.tick(at + 11);
        T.eq(2, u.downloads.resumed.size(), "the next look tries it again");
        T.eq(at + DAY, u.row(waits).getTriggerAt(), "and when it runs, it is set to the next time (a day after the first, not after this look)");

        Rig e = new Rig();
        ScheduleTask failing = e.create(5, at, DAY, "UTC");
        ScheduleTask fine = e.create(7, at, DAY, "UTC");
        e.downloads.beforeResume = id -> { if (id == 5) throw new IllegalStateException("boom"); };
        e.sched.tick(at + 1);
        T.eq(at, e.row(failing).getTriggerAt(), "a task that failed unexpectedly is left as it was");
        T.eq(true, e.row(failing).getEnabled(), "...and stays on");
        T.eq(at + DAY, e.row(fine).getTriggerAt(), "and does not stop another task from running at the same look");
        T.eq(2, e.downloads.resumed.size(), "both were tried");

        Rig b = new Rig();
        ScheduleTask orphan = b.create(5, at, null, null);
        b.schedules.insert(rowOf(null, at, 0L, null, null, true));          /* a row without a download, as hand-editing could leave one */
        b.sched.tick(at + 1);
        T.eq(false, b.row(orphan).getEnabled(), "(the task with a download ran and ended)");
        T.eq(1, b.downloads.resumed.size(), "a row with no download is not resumed");
        T.eq(true, b.schedules.findAll().stream().noneMatch(t -> Boolean.TRUE.equals(t.getEnabled())), "...and is switched off");
    }

    static ScheduleTask rowOf(Long download, Long trigger, Long repeat, Long anchor, String zone, boolean enabled) {
        ScheduleTask t = new ScheduleTask();
        t.setDownloadId(download); t.setTriggerAt(trigger); t.setRepeatSecs(repeat); t.setAnchorAt(anchor); t.setZone(zone); t.setEnabled(enabled);
        return t;
    }

    static void deletedMeanwhile() {
        T.section("A task that is deleted while its download is being resumed");
        Rig r = new Rig();
        long at = 5000;
        ScheduleTask repeating = r.create(5, at, DAY, "UTC");
        r.downloads.beforeResume = id -> r.sched.delete(repeating.getId());   /* the user clicks delete while the daemon waits for the core */
        r.sched.tick(at + 1);
        T.eq(1, r.downloads.resumed.size(), "its download was resumed");
        T.eq(null, r.schedules.get(repeating.getId()), "the task stays deleted");
        T.eq(0L, r.schedules.count(), "and nothing was saved in its place (it used to come back under a new id)");

        Rig o = new Rig();
        ScheduleTask once = o.create(5, at, null, null);
        o.downloads.beforeResume = id -> o.sched.delete(once.getId());
        o.sched.tick(at + 1);
        T.eq(0L, o.schedules.count(), "the same for a task that runs once");
    }

    static void rowsFromBefore() {
        T.section("Rows made before the first run and the zone were kept");
        Rig r = new Rig();
        long due = utc("2026-03-06T07:30:00Z");
        ScheduleTask old = r.schedules.insert(rowOf(5L, due, DAY, null, null, true));
        r.sched.tick(due + 5);
        ScheduleTask after = r.row(old);
        T.eq(due, after.getAnchorAt(), "a row with no start takes the time it was due at as its start");
        T.eq(null, after.getZone(), "its zone is still the daemon's own (none is made up)");
        T.eq(Recurrence.nextAfter(due, DAY, ZoneId.systemDefault(), due + 5), after.getTriggerAt(),
             "and its next run follows the clock of the daemon's zone");

        ScheduleTask unknown = r.schedules.insert(rowOf(5L, due, DAY, due, "Mars/Olympus_Mons", true));
        r.sched.tick(due + 5);
        T.eq(Recurrence.nextAfter(due, DAY, ZoneId.systemDefault(), due + 5), r.row(unknown).getTriggerAt(),
             "a zone this daemon does not know (the database came from elsewhere) is replaced by the daemon's own, not a reason to stop");
        T.eq(true, r.row(unknown).getEnabled(), "...and the task stays on");

        Rig q = new Rig();
        ScheduleTask nulls = q.schedules.insert(rowOf(5L, due, null, null, null, true));
        q.sched.tick(due + 5);
        T.eq(false, q.row(nulls).getEnabled(), "a row with no repeat at all runs once");
    }

    static void realigning() {
        T.section("A repeating task that waits for a time its clock no longer reaches");
        Rig r = new Rig();
        long now = utc("2026-06-10T12:00:00Z");
        long anchor = utc("2026-06-01T08:00:00Z");
        long correct = utc("2026-06-11T08:00:00Z");
        ScheduleTask parked = r.schedules.insert(rowOf(5L, now + 365 * DAY, DAY, anchor, "UTC", true));   /* worked out while the clock was a year ahead */
        ScheduleTask fine = r.schedules.insert(rowOf(5L, correct, DAY, anchor, "UTC", true));
        ScheduleTask onceLater = r.schedules.insert(rowOf(5L, now + 365 * DAY, 0L, null, null, true));
        ScheduleTask off = r.schedules.insert(rowOf(5L, now + 365 * DAY, DAY, anchor, "UTC", false));
        int savesBefore = r.schedules.saves.get();

        r.sched.tick(now);
        T.eq(correct, r.row(parked).getTriggerAt(), "a task waiting a year for its next run is set to the next one at the look after the clock was put right");
        T.eq(0, r.downloads.resumed.size(), "(it is not run: its time has not come)");
        T.eq(correct, r.row(fine).getTriggerAt(), "a task that waits for the right time is left alone");
        T.eq(now + 365 * DAY, r.row(onceLater).getTriggerAt(), "a task that runs once is left to wait for the time it was given");
        T.eq(now + 365 * DAY, r.row(off).getTriggerAt(), "a task that is off is left alone");
        T.eq(savesBefore + 1, r.schedules.saves.get(), "only the one that was wrong was saved");

        r.sched.tick(now + 5);
        T.eq(savesBefore + 1, r.schedules.saves.get(), "a look with nothing to do writes nothing");

        r.sched.tick(correct + 2);
        T.eq(2, r.downloads.resumed.size(), "and the two that wait for the next 08:00 run when it comes (both of them)");
        T.eq(correct + DAY, r.row(parked).getTriggerAt(), "...each set to the 08:00 after");

        /* The run it is set to is worked out on the clock of the task's own zone. Across a change of the clocks that is
         * not a day of 24 hours, so it differs from what the daemon's zone would give, whichever zone the daemon is in:
         * it cannot be both New York and Sydney. (In both the clocks have gone back, so the run is an hour later than
         * 24 hours from the one before.) */
        Rig z = new Rig();
        long fall = utc("2026-11-03T12:00:00Z");                      /* New York went back on Nov 1: 02:30 is now 07:30 UTC */
        ScheduleTask ny = z.schedules.insert(rowOf(5L, fall + 365 * DAY, DAY, utc("2026-10-25T06:30:00Z"), "America/New_York", true));
        z.sched.tick(fall);
        T.eq(utc("2026-11-04T07:30:00Z"), z.row(ny).getTriggerAt(), "New York, 02:30: a task parked far ahead is set to the next 02:30 on the clock there (07:30 UTC, an hour after the 24-hour count)");

        Rig s = new Rig();
        long autumn = utc("2026-04-08T03:00:00Z");                    /* Sydney went back on Apr 5: 10:00 is now 00:00 UTC */
        ScheduleTask sydney = s.schedules.insert(rowOf(5L, autumn + 365 * DAY, DAY, utc("2026-03-29T23:00:00Z"), "Australia/Sydney", true));
        s.sched.tick(autumn);
        T.eq(utc("2026-04-09T00:00:00Z"), s.row(sydney).getTriggerAt(), "Sydney, 10:00: set to the next 10:00 on the clock there (00:00 UTC, an hour after the 24-hour count)");
    }
}
