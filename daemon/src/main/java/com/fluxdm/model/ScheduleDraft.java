/* FluxDM — model/ScheduleDraft.java
 * What a client sends to make a schedule task (POST /api/scheduler). Only these four fields are read: an id, a state
 * or a time of the next run in the body is ignored, so a request cannot overwrite another task or start one switched
 * off. service/SchedulerService says what each may hold.
 *
 *   downloadId  the download to resume
 *   triggerAt   the first run, in epoch seconds
 *   repeatSecs  0 or missing for a task that runs once; otherwise the seconds between runs (service/Recurrence)
 *   zone        the time zone whose clock a repeat of whole days follows, as an IANA name ("Africa/Nairobi");
 *               missing for the daemon's own. Read only for such a repeat: any other task does not depend on it. */
package com.fluxdm.model;

public record ScheduleDraft(Long downloadId, Long triggerAt, Long repeatSecs, String zone) {}
