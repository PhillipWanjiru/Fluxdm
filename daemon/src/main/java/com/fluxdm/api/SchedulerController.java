/* FluxDM — api/SchedulerController.java
 * The schedule tasks (service/SchedulerService says what they may hold, service/Recurrence how a repeat is counted):
 *
 *   GET    /api/scheduler        all of them, finished ones too
 *   POST   /api/scheduler        make one: {"downloadId": 5, "triggerAt": 1788652800, "repeatSecs": 86400, "zone": "Africa/Nairobi"}
 *   DELETE /api/scheduler/{id}   delete one
 *
 * triggerAt is the first run in epoch seconds. repeatSecs is missing or 0 for a task that runs once. A repeat of whole
 * days keeps the clock time of the first run in zone (an IANA name; the daemon's own when it is missing), so it does not
 * move when the clocks change; any other repeat is that many seconds of real time, and zone is not read.
 * A task comes back as {"id", "downloadId", "triggerAt", "anchorAt", "repeatSecs", "zone", "enabled"}, where triggerAt is
 * the next run. A refusal is a 400, a 404 or a 409 with {"error": "..."} (api/ApiExceptionHandler). */
package com.fluxdm.api;
import com.fluxdm.model.ScheduleDraft;
import com.fluxdm.model.ScheduleTask;
import com.fluxdm.service.SchedulerService;
import org.springframework.web.bind.annotation.*;
import java.util.List;

@RestController
@RequestMapping("/api/scheduler")
public class SchedulerController {

    private final SchedulerService schedulerService;

    public SchedulerController(SchedulerService schedulerService) {
        this.schedulerService = schedulerService;
    }

    @GetMapping
    public List<ScheduleTask> getAll() { return schedulerService.getAll(); }

    @PostMapping
    public ScheduleTask create(@RequestBody ScheduleDraft draft) { return schedulerService.create(draft); }

    @DeleteMapping("/{id}")
    public void delete(@PathVariable long id) { schedulerService.delete(id); }
}
