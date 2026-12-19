/* FluxDM — model/ScheduleTask.java
 * A task that resumes a download at a set time, once or repeatedly (service/SchedulerService, service/Recurrence).
 *
 *   triggerAt   when it runs next, epoch seconds: what the daemon looks for
 *   anchorAt    the first run of a repeating task, which its later runs are counted from; null in a row made before
 *               it was kept, which then takes the time it was due at the first run it makes
 *   repeatSecs  0 for a task that runs once
 *   zone        the time zone whose clock a repeat of whole days follows; null for any other task, and in a row made
 *               before it was kept, which then follows the daemon's own zone
 *   enabled     false once a task has run for the last time */
package com.fluxdm.model;
import jakarta.persistence.*;

@Entity
@Table(name = "schedule_tasks")
public class ScheduleTask {
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long    id;
    private Long    downloadId;
    private Long    triggerAt;
    private Long    anchorAt;
    private Long    repeatSecs = 0L;
    private String  zone;
    private Boolean enabled    = true;

    public Long    getId()          { return id; }
    public void    setId(Long id)   { this.id = id; }
    public Long    getDownloadId()  { return downloadId; }
    public void    setDownloadId(Long d){ this.downloadId = d; }
    public Long    getTriggerAt()   { return triggerAt; }
    public void    setTriggerAt(Long t){ this.triggerAt = t; }
    public Long    getAnchorAt()    { return anchorAt; }
    public void    setAnchorAt(Long a){ this.anchorAt = a; }
    public Long    getRepeatSecs()  { return repeatSecs; }
    public void    setRepeatSecs(Long r){ this.repeatSecs = r; }
    public String  getZone()        { return zone; }
    public void    setZone(String z){ this.zone = z; }
    public Boolean getEnabled()     { return enabled; }
    public void    setEnabled(Boolean e){ this.enabled = e; }
}
