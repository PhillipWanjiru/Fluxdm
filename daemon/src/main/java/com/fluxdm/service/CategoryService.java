/* FluxDM — service/CategoryService.java
 * The categories: a name, a default folder and the file extensions that put a file in the category.
 *
 * A download is not stored with a category. Its file name decides, so a change here also sorts the downloads that
 * already exist: the longest extension that ends the name wins (a.tar.gz belongs to .tar.gz, not to .gz), the letters
 * do not matter, a name that is only an extension has none, and a file that fits no category goes to the one with no
 * extensions, if there is one. The daemon keeps the list and the rules for it; the sorting is done by whoever shows
 * the downloads (the interface, model/categories.js).
 *
 * What is kept sensible, and said to the client as a 400 (the request is wrong) or a 409 (it is wrong for the
 * categories there are):
 *
 *   name        1 to 40 characters, in one form (Unicode NFC, the ends stripped, a run of spaces made one) and with
 *               nothing that cannot be seen or told apart: no control or invisible character, no space but the
 *               ordinary one, no private-use or unassigned code point. The joiners that Persian, Indic and emoji need
 *               stay. No two names are the same as a person reads them: the comparison ignores the letters' case
 *               (Straße is STRASSE), the compatibility forms (a full-width Video is Video) and the joiners, so a name
 *               cannot be made to look like another by how it is typed. (Look-alikes from different alphabets, a
 *               Latin a and a Cyrillic а, are different names: telling them apart needs the Unicode confusables
 *               tables, which the Java library does not have.)
 *   folder      empty (the category has none and the default folder is offered), "~", "~/..." or an absolute path,
 *               with no control character, no trailing slash, not the root, at most 512 bytes in UTF-8
 *   extensions  at most 64, each in one form (lower case, with its dot: .mp4, .tar.gz), 2 to 24 characters, letters,
 *               digits and - _ + with single dots between them; "mp4" and "*.mp4" are read as .mp4; a repeat is
 *               dropped; each extension is in one category only; one category, and only one, has none, and takes
 *               the files that fit no other
 *   categories  at most 64, and never fewer than one
 *
 * Every check runs before anything is changed, so a refused request leaves the category as it was. The methods are
 * synchronized because the database has no constraint of its own to refuse a second "Video" (its UNIQUE is for the
 * exact text, and a limit on the number of rows or on the extensions shared across rows is not one it can have).
 *
 * A first start with no categories makes the defaults below. Only the first three name a folder: the others follow
 * the default folder in Settings, so changing that is not overruled. db/seeds/defaults.sql lists the same ones,
 * and CategoryServiceTest compares the two.
 */
package com.fluxdm.service;

import com.fluxdm.db.CategoryRepository;
import com.fluxdm.model.Category;
import com.fluxdm.model.CategoryDraft;
import com.fluxdm.model.CategoryView;
import jakarta.annotation.PostConstruct;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

@Service
public class CategoryService {

    private static final Logger log = LoggerFactory.getLogger(CategoryService.class);

    public static final int MAX_CATEGORIES      = 64;
    public static final int MAX_NAME_CHARS      = 40;
    public static final int MAX_FOLDER_BYTES    = 512;   /* the core takes 1023 bytes for the whole path, file name included */
    public static final int MAX_EXTENSIONS      = 64;
    public static final int MAX_EXTENSION_CHARS = 24;    /* the dot included */

    /** What a first start makes. */
    public static final List<CategoryDraft> DEFAULTS = List.of(
        new CategoryDraft("Video", "~/Videos",
            List.of(".mp4", ".mkv", ".webm", ".avi", ".mov", ".m4v", ".wmv", ".flv", ".mpg", ".mpeg")),
        new CategoryDraft("Audio", "~/Music",
            List.of(".mp3", ".flac", ".wav", ".aac", ".m4a", ".ogg", ".opus", ".wma")),
        new CategoryDraft("Documents", "~/Documents",
            List.of(".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".epub", ".txt")),
        new CategoryDraft("Compressed", null,
            List.of(".zip", ".rar", ".7z", ".tar", ".gz", ".tar.gz", ".tgz", ".bz2", ".tar.bz2", ".xz", ".tar.xz", ".zst")),
        new CategoryDraft("Software", null,
            List.of(".deb", ".rpm", ".appimage", ".exe", ".msi", ".dmg", ".apk", ".iso", ".img")),
        new CategoryDraft("General", null, List.of()));

    private final CategoryRepository repository;

    public CategoryService(CategoryRepository repository) {
        this.repository = repository;
    }

    @PostConstruct
    void seedOnStart() {
        if (seedIfEmpty()) log.info("no categories yet: made the {} defaults", DEFAULTS.size());
    }

    /** Makes the default categories when there are none. Returns whether it did. */
    public synchronized boolean seedIfEmpty() {
        if (repository.count() > 0) return false;
        List<Category> made = new ArrayList<>();
        for (CategoryDraft draft : DEFAULTS) {
            Category category = new Category();
            apply(category, clean(draft));
            made.add(category);
        }
        repository.saveAll(made);   /* one transaction: all of them or none, so a start that stopped halfway is not taken for a finished one */
        return true;
    }

    /** All categories, in the order they were made. */
    public synchronized List<CategoryView> list() {
        return all().stream().map(CategoryService::view).toList();
    }

    public synchronized CategoryView create(CategoryDraft draft) {
        Clean clean = clean(draft);
        List<Category> existing = all();
        if (existing.size() >= MAX_CATEGORIES)
            throw DownloadException.conflict("there are already " + MAX_CATEGORIES + " categories; delete one first");
        refuseClashes(existing, clean);
        Category category = new Category();
        apply(category, clean);
        return view(repository.save(category));
    }

    public synchronized CategoryView update(long id, CategoryDraft draft) {
        List<Category> existing = all();
        Category target = find(existing, id);
        Clean clean = clean(draft);
        refuseClashes(existing.stream().filter(c -> c != target).toList(), clean);
        apply(target, clean);
        return view(repository.save(target));
    }

    public synchronized void delete(long id) {
        List<Category> existing = all();
        find(existing, id);
        if (existing.size() <= 1)
            throw DownloadException.conflict("there has to be at least one category; make another before deleting this one");
        repository.deleteById(id);
    }

    /* ── What is stored ────────────────────────────────────────────────────── */

    private List<Category> all() {
        List<Category> categories = new ArrayList<>(repository.findAll());
        categories.sort(Comparator.comparingLong(Category::getId));  /* a database owes no order */
        return categories;
    }

    private static Category find(List<Category> categories, long id) {
        for (Category c : categories) if (c.getId() == id) return c;
        throw DownloadException.notFound("no category with id " + id);
    }

    private static void apply(Category category, Clean clean) {
        category.setName(clean.name());
        category.setSavePath(clean.folder());
        category.setExtensions(clean.extensions().isEmpty() ? null : String.join(",", clean.extensions()));
    }

    private static CategoryView view(Category c) {
        String folder = c.getSavePath() == null || c.getSavePath().isBlank() ? null : c.getSavePath();
        return new CategoryView(c.getId(), c.getName(), folder, extensionsOf(c));
    }

    /** The extensions of a stored category. A row that was written by hand is read as leniently as it can be:
     *  lower case, with its dot, and no blanks. */
    private static List<String> extensionsOf(Category c) {
        String stored = c.getExtensions();
        if (stored == null || stored.isBlank()) return List.of();
        Set<String> out = new LinkedHashSet<>();
        for (String part : stored.split(",")) {
            String ext = part.strip().toLowerCase(Locale.ROOT);
            if (!ext.isEmpty()) out.add(ext.startsWith(".") ? ext : "." + ext);
        }
        return List.copyOf(out);
    }

    /* ── What a request may hold, on its own ───────────────────────────────── */

    /** A request that passed every check that needs no other category, in the forms that are stored. */
    private record Clean(String name, String key, String folder, List<String> extensions) {}

    private static Clean clean(CategoryDraft draft) {
        if (draft == null) throw DownloadException.badRequest("a category is required");
        String name = cleanName(draft.name());
        return new Clean(name, nameKey(name), cleanFolder(draft.savePath()), cleanExtensions(draft.extensions()));
    }

    static String cleanName(String raw) {
        if (raw == null) throw DownloadException.badRequest("name is required");
        String stripped = Normalizer.normalize(raw.strip(), Normalizer.Form.NFC);
        StringBuilder name = new StringBuilder(stripped.length());
        boolean spaced = false;
        for (int i = 0; i < stripped.length(); ) {
            int cp = stripped.codePointAt(i);
            i += Character.charCount(cp);
            if (cp == ' ') {
                if (!spaced) name.append(' ');
                spaced = true;
                continue;
            }
            spaced = false;
            if (!allowedInName(cp))
                throw DownloadException.badRequest("name cannot contain control or invisible characters, or any space but the ordinary one");
            name.appendCodePoint(cp);
        }
        if (name.isEmpty()) throw DownloadException.badRequest("name is required");
        if (name.codePointCount(0, name.length()) > MAX_NAME_CHARS)
            throw DownloadException.badRequest("name is too long (at most " + MAX_NAME_CHARS + " characters)");
        return name.toString();
    }

    private static boolean allowedInName(int cp) {
        return switch (Character.getType(cp)) {
            case Character.CONTROL, Character.UNASSIGNED, Character.PRIVATE_USE, Character.SURROGATE,
                 Character.LINE_SEPARATOR, Character.PARAGRAPH_SEPARATOR, Character.SPACE_SEPARATOR -> false;
            case Character.FORMAT -> cp == 0x200C || cp == 0x200D;   /* the joiners that some alphabets are written with */
            default -> true;
        };
    }

    /** What two names have in common when a person reads them as the same. */
    static String nameKey(String name) {
        String key = Normalizer.normalize(name, Normalizer.Form.NFKC).replace("\u200C", "").replace("\u200D", "");
        return key.toUpperCase(Locale.ROOT).toLowerCase(Locale.ROOT);
    }

    /** The folder as it is stored, or null for none. */
    static String cleanFolder(String raw) {
        if (raw == null) return null;
        String folder = raw.strip();
        if (folder.isEmpty()) return null;
        if (DownloadService.hasControlChars(folder))
            throw DownloadException.badRequest("folder contains control characters");
        if (!(folder.equals("~") || folder.startsWith("~/") || folder.startsWith("/")))
            throw DownloadException.badRequest("folder must be an absolute path (start with / or ~/)");
        int end = folder.length();
        while (end > 1 && folder.charAt(end - 1) == '/') end--;
        folder = folder.substring(0, end);
        if (folder.equals("/")) throw DownloadException.badRequest("folder cannot be the root of the disk");
        if (folder.getBytes(StandardCharsets.UTF_8).length > MAX_FOLDER_BYTES)
            throw DownloadException.badRequest("folder is too long (at most " + MAX_FOLDER_BYTES + " bytes)");
        return folder;
    }

    static List<String> cleanExtensions(List<String> raw) {
        Set<String> out = new LinkedHashSet<>();
        if (raw != null) {
            for (String item : raw) {
                if (item == null) throw DownloadException.badRequest("extensions must be a list of text");
                String ext = cleanExtension(item);
                if (ext != null) out.add(ext);
            }
        }
        if (out.size() > MAX_EXTENSIONS)
            throw DownloadException.badRequest("a category can have at most " + MAX_EXTENSIONS + " extensions");
        return List.copyOf(out);
    }

    /** One extension in its one form, or null when what was sent is blank. */
    static String cleanExtension(String item) {
        String text = item.strip();
        if (text.isEmpty()) return null;
        String ext = Normalizer.normalize(text.toLowerCase(Locale.ROOT), Normalizer.Form.NFC);
        if (ext.startsWith("*.")) ext = ext.substring(1);
        if (!ext.startsWith(".")) ext = "." + ext;
        if (!wellFormed(ext))
            throw DownloadException.badRequest("extension " + shown(text)
                + " is not valid: use letters, digits and - _ +, with single dots between them");
        if (ext.codePointCount(0, ext.length()) > MAX_EXTENSION_CHARS)
            throw DownloadException.badRequest("extension " + shown(text) + " is too long (at most " + MAX_EXTENSION_CHARS + " characters)");
        return ext;
    }

    /** `ext` starts with a dot. A dot alone, like any extension that ends with a dot, is not well formed. */
    private static boolean wellFormed(String ext) {
        if (ext.charAt(ext.length() - 1) == '.') return false;
        boolean afterDot = true;
        for (int i = 1; i < ext.length(); ) {
            int cp = ext.codePointAt(i);
            i += Character.charCount(cp);
            if (cp == '.') {
                if (afterDot) return false;
                afterDot = true;
                continue;
            }
            afterDot = false;
            if (!(Character.isLetterOrDigit(cp) || cp == '_' || cp == '-' || cp == '+' || isMark(cp))) return false;
        }
        return true;
    }

    private static boolean isMark(int cp) {
        int type = Character.getType(cp);
        return type == Character.NON_SPACING_MARK || type == Character.ENCLOSING_MARK || type == Character.COMBINING_SPACING_MARK;
    }

    /** What the client sent, to put in a message: cut short, with no control character in it. */
    private static String shown(String text) {
        StringBuilder out = new StringBuilder("\"");
        text.codePoints().limit(30).forEach(cp -> out.appendCodePoint(Character.isISOControl(cp) ? '?' : cp));
        if (text.codePointCount(0, text.length()) > 30) out.append('…');
        return out.append('"').toString();
    }

    /* ── What a request may hold, given the other categories ───────────────── */

    private static void refuseClashes(List<Category> others, Clean clean) {
        for (Category other : others)
            if (nameKey(other.getName()).equals(clean.key()))
                throw DownloadException.conflict("there is already a category named \"" + other.getName() + "\"");

        Map<String, Category> owner = new LinkedHashMap<>();
        for (Category other : others) for (String ext : extensionsOf(other)) owner.putIfAbsent(ext, other);
        for (String ext : clean.extensions()) {
            Category holder = owner.get(ext);
            if (holder != null)
                throw DownloadException.conflict("the extension " + ext + " is already in the category \"" + holder.getName() + "\"");
        }

        if (clean.extensions().isEmpty())
            for (Category other : others)
                if (extensionsOf(other).isEmpty())
                    throw DownloadException.conflict("\"" + other.getName()
                        + "\" already takes the files that fit no other category, and only one category can have no extensions");
    }
}
