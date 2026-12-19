/* FluxDM — tests/java/harness/MemSchedules.java
 * In-memory ScheduleRepository that behaves like JPA with open-in-view off: what is stored and what is returned
 * are COPIES, so a change that is not saved is lost, and saving a task that was deleted meanwhile inserts it again
 * under a new id (what merge does with an entity whose row is gone). */
package harness;

import com.fluxdm.db.ScheduleRepository;
import com.fluxdm.model.ScheduleTask;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.concurrent.atomic.AtomicInteger;

public final class MemSchedules implements ScheduleRepository {

    private final Map<Long, ScheduleTask> rows = new TreeMap<>();
    private long seq;

    /** How many times a task has been saved. */
    public final AtomicInteger saves = new AtomicInteger();

    public static ScheduleTask copy(ScheduleTask s) {
        ScheduleTask t = new ScheduleTask();
        t.setId(s.getId());
        t.setDownloadId(s.getDownloadId());
        t.setTriggerAt(s.getTriggerAt());
        t.setAnchorAt(s.getAnchorAt());
        t.setRepeatSecs(s.getRepeatSecs());
        t.setZone(s.getZone());
        t.setEnabled(s.getEnabled());
        return t;
    }

    @Override public synchronized List<ScheduleTask> findAll() {
        List<ScheduleTask> out = new ArrayList<>();
        for (ScheduleTask t : rows.values()) out.add(copy(t));
        return out;
    }

    @Override public synchronized Optional<ScheduleTask> findById(Long id) {
        ScheduleTask t = rows.get(id);
        return t == null ? Optional.empty() : Optional.of(copy(t));
    }

    @SuppressWarnings("unchecked")
    @Override public synchronized <S extends ScheduleTask> S save(S e) {
        saves.incrementAndGet();
        if (e.getId() == null) {                                   /* new: the entity itself gets the id */
            e.setId(++seq);
            rows.put(e.getId(), copy(e));
            return e;
        }
        if (rows.containsKey(e.getId())) {                          /* a row that is there: updated */
            rows.put(e.getId(), copy(e));
            return e;
        }
        ScheduleTask again = copy(e);                               /* a row that is gone: inserted under a new id */
        again.setId(++seq);
        rows.put(again.getId(), again);
        return (S) copy(again);
    }

    @Override public synchronized void deleteById(Long id) { rows.remove(id); }
    @Override public synchronized long count() { return rows.size(); }
    @Override public synchronized boolean existsById(Long id) { return rows.containsKey(id); }

    @Override public synchronized List<ScheduleTask> findByEnabledTrueAndTriggerAtLessThanEqual(long now) {
        List<ScheduleTask> out = new ArrayList<>();
        for (ScheduleTask t : rows.values())
            if (Boolean.TRUE.equals(t.getEnabled()) && t.getTriggerAt() != null && t.getTriggerAt() <= now) out.add(copy(t));
        return out;
    }

    /** A task as it is stored now, or null. */
    public synchronized ScheduleTask get(long id) {
        ScheduleTask t = rows.get(id);
        return t == null ? null : copy(t);
    }

    /** A row as an earlier version of the daemon, or anyone, could have left it: stored as it is, with the id it has. */
    public synchronized ScheduleTask insert(ScheduleTask row) {
        ScheduleTask t = copy(row);
        t.setId(row.getId() != null ? row.getId() : ++seq);
        seq = Math.max(seq, t.getId());
        rows.put(t.getId(), t);
        return copy(t);
    }
}
