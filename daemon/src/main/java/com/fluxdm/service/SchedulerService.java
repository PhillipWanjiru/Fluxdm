/* FluxDM — service/SchedulerService.java
 * Schedule tasks: resume a download at a set time, once or repeatedly.
 *
 * Every ten seconds the daemon looks for the tasks whose time has come and resumes their downloads. When a task
 * ran, it is set to its next run, or switched off when it does not repeat (service/Recurrence works the next run
 * out). A task ends when there is nothing left for it to resume: its download is gone or complete.
 *
 * Reading a task, resuming its download (which can wait for the core) and saving the task are three steps, and
 * the user can delete the task between them. So the lock is held for the reading and for the saving, never while
 * the download is resumed, and the task is read again before it is saved: one that was deleted meanwhile stays
 * deleted. */
package com.fluxdm.service;

import com.fluxdm.db.ScheduleRepository;
import com.fluxdm.model.Download;
import com.fluxdm.model.ScheduleDraft;
import com.fluxdm.model.ScheduleTask;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.time.DateTimeException;
import java.time.Instant;
import java.time.ZoneId;
import java.util.List;

@Service
public class SchedulerService {

    private static final Logger log = LoggerFactory.getLogger(SchedulerService.class);

    /** What a client may ask for. The shortest repeat is a minute because the daemon looks every ten seconds. */
    public static final long MIN_REPEAT_SECS = 60;
    public static final long MAX_REPEAT_SECS = 366 * Recurrence.DAY_SECS;
    public static final long MAX_TIME        = 253_402_300_799L;       /* 9999-12-31T23:59:59Z, the last year with four digits */
    private static final int MAX_ZONE_CHARS  = 64;

    private final ScheduleRepository repository;
    private final DownloadService    downloadService;

    /** Guards every read-modify-write of a task. Never held while a download is being resumed. */
    private final Object lock = new Object();

    public SchedulerService(ScheduleRepository repository, DownloadService downloadService) {
        this.repository      = repository;
        this.downloadService = downloadService;
    }

    public List<ScheduleTask> getAll() { return repository.findAll(); }

    /** Validates and stores a new task. Nothing in the request but the four fields of a {@link ScheduleDraft} is used. */
    public ScheduleTask create(ScheduleDraft draft) {
        ScheduleTask task = validated(draft);
        long id = task.getDownloadId();
        Download download = downloadService.findById(id).orElseThrow(() -> DownloadException.notFound(id));
        if (download.getStatus() != null && download.getStatus() == DownloadService.STATUS_DONE)
            throw DownloadException.conflict("download " + id + " is already complete: there is nothing to start");
        synchronized (lock) {
            return repository.save(task);
        }
    }

    public void delete(long id) {
        synchronized (lock) {
            repository.deleteById(id);
        }
    }

    @Scheduled(fixedDelay = 10_000)
    public void tick() { tick(Instant.now().getEpochSecond()); }

    /** One look at the tasks as they are at {@code now} (epoch seconds). */
    public void tick(long now) {
        realign(now);
        for (ScheduleTask due : repository.findByEnabledTrueAndTriggerAtLessThanEqual(now)) {
            try {
                run(due, now);
            } catch (RuntimeException e) {
                log.error("schedule task {} failed; it is tried again at the next look", due.getId(), e);
            }
        }
    }

    /** Resumes the download of a due task and sets the task to its next run, or ends it. */
    private void run(ScheduleTask due, long now) {
        boolean over = due.getDownloadId() == null;                  /* nothing to resume: a row that was edited by hand */
        if (!over) {
            try {
                downloadService.resume(due.getDownloadId());
            } catch (DownloadException e) {
                switch (e.kind()) {
                    case UNAVAILABLE -> {
                        /* fluxdm-core is not ready: leave the task as it is and try again at the next look */
                        log.warn("scheduled resume of download {} postponed: {}", due.getDownloadId(), e.getMessage());
                        return;
                    }
                    case NOT_FOUND, CONFLICT -> {
                        /* the download is gone, or complete: there will never be anything to resume */
                        log.info("schedule task {} ends: {}", due.getId(), e.getMessage());
                        over = true;
                    }
                    default -> log.warn("scheduled resume of download {} skipped: {}", due.getDownloadId(), e.getMessage());
                }
            }
        }

        synchronized (lock) {
            ScheduleTask task = repository.findById(due.getId()).orElse(null);
            if (task == null) return;                                /* deleted while its download was being resumed */
            if (over || !repeats(task)) {
                task.setEnabled(false);
            } else {
                long anchor = anchorOf(task);
                task.setAnchorAt(anchor);                            /* a row made before the anchor was kept takes the time it was due at */
                task.setTriggerAt(Recurrence.nextAfter(anchor, task.getRepeatSecs(), zoneOf(task, true), now));
            }
            repository.save(task);
        }
    }

    /** A repeating task that is waiting for a later time than its next run would be now is set to that run. Its time was
     *  worked out when the clock was ahead of where it is now (a clock set back, or a date that was wrong and was put
     *  right), and left alone it would wait out the difference. A change in the time zone rules does the same. */
    private void realign(long now) {
        for (ScheduleTask seen : repository.findAll()) {
            if (!Boolean.TRUE.equals(seen.getEnabled()) || seen.getTriggerAt() == null || seen.getTriggerAt() <= now || !repeats(seen))
                continue;
            try {
                long next = Recurrence.nextAfter(anchorOf(seen), seen.getRepeatSecs(), zoneOf(seen, false), now);
                if (seen.getTriggerAt() <= next) continue;
                synchronized (lock) {
                    ScheduleTask task = repository.findById(seen.getId()).orElse(null);
                    if (task == null || !Boolean.TRUE.equals(task.getEnabled()) || task.getTriggerAt() == null || task.getTriggerAt() <= next)
                        continue;
                    log.warn("schedule task {} was waiting for {}, later than its next run {}; the clock or the time zone rules changed",
                             task.getId(), task.getTriggerAt(), next);
                    task.setTriggerAt(next);
                    repository.save(task);
                }
            } catch (RuntimeException e) {
                log.error("schedule task {} could not be checked against the clock", seen.getId(), e);
            }
        }
    }

    /* ── Rows ──────────────────────────────────────────────────────────────── */

    private static boolean repeats(ScheduleTask task) {
        return task.getRepeatSecs() != null && task.getRepeatSecs() > 0;
    }

    /** The first run of the series; a row made before it was kept has only the time it is due at. */
    private static long anchorOf(ScheduleTask task) {
        return task.getAnchorAt() != null ? task.getAnchorAt() : task.getTriggerAt();
    }

    /** The zone a repeat of whole days follows: the task's own, or the daemon's when the row has none. A zone this
     *  daemon does not know (the database came from a machine with newer zone data) is not a reason to stop; it
     *  is reported when {@code report} is set, which is once per run and not at every look. */
    private static ZoneId zoneOf(ScheduleTask task, boolean report) {
        if (task.getZone() != null) {
            try {
                return ZoneId.of(task.getZone());
            } catch (DateTimeException e) {
                if (report)
                    log.warn("schedule task {} has the time zone {}, which this daemon does not know; using its own zone",
                             task.getId(), task.getZone());
            }
        }
        return ZoneId.systemDefault();
    }

    /* ── What a client may ask for ────────────────────────────────────────── */

    private static ScheduleTask validated(ScheduleDraft draft) {
        if (draft == null) throw DownloadException.badRequest("a schedule is required");
        if (draft.downloadId() == null || draft.downloadId() <= 0)
            throw DownloadException.badRequest("downloadId is required");
        if (draft.triggerAt() == null || draft.triggerAt() < 1 || draft.triggerAt() > MAX_TIME)
            throw DownloadException.badRequest("triggerAt is required: a time in epoch seconds, from 1 to " + MAX_TIME);
        long repeat = draft.repeatSecs() == null ? 0 : draft.repeatSecs();
        if (repeat != 0 && (repeat < MIN_REPEAT_SECS || repeat > MAX_REPEAT_SECS))
            throw DownloadException.badRequest("repeatSecs must be 0 (once) or from " + MIN_REPEAT_SECS + " to " + MAX_REPEAT_SECS + " seconds");

        ScheduleTask task = new ScheduleTask();
        task.setDownloadId(draft.downloadId());
        task.setTriggerAt(draft.triggerAt());
        task.setAnchorAt(draft.triggerAt());
        task.setRepeatSecs(repeat);
        task.setEnabled(true);
        /* Only a repeat of whole days follows a clock, so only it needs a zone, and only it is refused for a bad one:
         * a task that runs once, or every few hours, never depends on the zone and is not turned away for it. */
        if (Recurrence.followsClock(repeat)) task.setZone(zone(draft.zone()).getId());
        return task;
    }

    private static ZoneId zone(String name) {
        if (name == null || name.isBlank()) return ZoneId.systemDefault();
        String id = name.strip();
        if (id.length() > MAX_ZONE_CHARS) throw DownloadException.badRequest("zone is too long (at most " + MAX_ZONE_CHARS + " characters)");
        try {
            return ZoneId.of(id);
        } catch (DateTimeException e) {
            throw DownloadException.badRequest("zone is not a time zone this daemon knows: " + id);
        }
    }
}
