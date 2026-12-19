/* FluxDM — tests/java/harness/MemCategories.java
 * In-memory CategoryRepository that behaves like JPA with open-in-view off, as MemDownloads does: what is stored and
 * what is returned are COPIES, so a service that changes a category and forgets to save it loses the change, exactly as
 * it would against the real database. Two more things a real database does that a test should not be spared:
 *
 *   - findAll() owes no order, and this one hands the rows back newest first;
 *   - a save or a delete takes time (writeDelayMs), so that two requests at the same moment have a window in which
 *     both of them could see the same state, and a store can fail (failSaves, which fails deletes too, or failAfter:
 *     the saves that work before one does).
 *
 * saveAll is one transaction, as it is in Spring Data: when one of the saves fails, none of them is kept. */
package harness;

import com.fluxdm.db.CategoryRepository;
import com.fluxdm.model.Category;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

public final class MemCategories implements CategoryRepository {

    private final Map<Long, Category> rows = new ConcurrentHashMap<>();
    private final AtomicLong seq = new AtomicLong();
    public final AtomicInteger saves = new AtomicInteger();
    public final AtomicInteger deletes = new AtomicInteger();
    public volatile long writeDelayMs;
    public volatile boolean failSaves;
    public volatile int failAfter = -1;      /* the number of saves that work before the next one fails; -1 for never */

    public static Category copy(Category s) {
        Category c = new Category();
        c.setId(s.getId());
        c.setName(s.getName());
        c.setSavePath(s.getSavePath());
        c.setExtensions(s.getExtensions());
        return c;
    }

    @Override public List<Category> findAll() {
        List<Category> out = new ArrayList<>();
        for (Category c : rows.values()) out.add(copy(c));
        out.sort(Comparator.comparingLong(Category::getId).reversed());
        return out;
    }

    @Override public Optional<Category> findById(Long id) {
        Category c = rows.get(id);
        return c == null ? Optional.empty() : Optional.of(copy(c));
    }

    @SuppressWarnings("unchecked")
    @Override public <S extends Category> S save(S e) {
        if (writeDelayMs > 0) sleep(writeDelayMs);
        if (failSaves || (failAfter >= 0 && saves.get() >= failAfter)) throw new IllegalStateException("the disk is full");
        saves.incrementAndGet();
        boolean isNew = e.getId() == null;
        if (isNew) e.setId(seq.incrementAndGet());
        rows.put(e.getId(), copy(e));
        return isNew ? e : (S) copy(e);
    }

    @Override public synchronized <S extends Category> List<S> saveAll(Iterable<S> entities) {
        Map<Long, Category> kept = new java.util.HashMap<>(rows);
        long keptSeq = seq.get();
        int keptSaves = saves.get();
        List<S> out = new ArrayList<>();
        try {
            for (S e : entities) out.add(save(e));
            return out;
        } catch (RuntimeException failure) {                    /* rolled back */
            rows.clear();
            rows.putAll(kept);
            seq.set(keptSeq);
            saves.set(keptSaves);
            throw failure;
        }
    }

    @Override public void deleteById(Long id) {
        if (writeDelayMs > 0) sleep(writeDelayMs);
        if (failSaves) throw new IllegalStateException("the disk is full");
        deletes.incrementAndGet();
        rows.remove(id);
    }
    @Override public long count() { return rows.size(); }
    @Override public boolean existsById(Long id) { return rows.containsKey(id); }

    /** Test shortcut: store a row as it is, with whatever is in it (a row written by hand, say). */
    public Category insert(String name, String savePath, String extensions) {
        Category c = new Category();
        c.setName(name);
        c.setSavePath(savePath);
        c.setExtensions(extensions);
        return save(c);
    }

    /** The row as it is stored, or null. */
    public Category row(long id) {
        Category c = rows.get(id);
        return c == null ? null : copy(c);
    }

    private static void sleep(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }
}
