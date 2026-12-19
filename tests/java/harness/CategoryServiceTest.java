/* FluxDM — tests/java/harness/CategoryServiceTest.java
 * CategoryService and CategoryController against an in-memory repository: what a name, a folder and an extension may
 * hold, what the other categories forbid, the limits, requests at the same moment against a slow store, what Spring
 * reads off the classes, and that db/seeds/defaults.sql lists the defaults the service makes. */
package harness;

import com.fluxdm.api.ApiExceptionHandler;
import com.fluxdm.api.CategoryController;
import com.fluxdm.db.CategoryRepository;
import com.fluxdm.model.Category;
import com.fluxdm.model.CategoryDraft;
import com.fluxdm.model.CategoryView;
import com.fluxdm.service.CategoryService;
import com.fluxdm.service.DownloadException;
import com.fluxdm.service.DownloadException.Kind;
import jakarta.annotation.PostConstruct;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Repository;
import org.springframework.stereotype.Service;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.lang.reflect.Method;
import java.lang.reflect.RecordComponent;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.IntFunction;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class CategoryServiceTest {

    /* ── Helpers ───────────────────────────────────────────────────────────── */

    static final class Env {
        final MemCategories repo = new MemCategories();
        final CategoryService svc = new CategoryService(repo);
        Env withDefaults() { svc.seedIfEmpty(); return this; }
    }

    static Env empty()    { return new Env(); }
    static Env defaults() { return new Env().withDefaults(); }

    static CategoryDraft d(String name, String folder, String... extensions) {
        return new CategoryDraft(name, folder, Arrays.asList(extensions));
    }

    @FunctionalInterface interface Call { void run() throws Exception; }

    /** What the call throws when it throws a DownloadException; null when it throws nothing. */
    static DownloadException thrown(Call call) {
        try { call.run(); return null; }
        catch (DownloadException e) { return e; }
        catch (Exception e) { T.ok(false, "threw " + e + " where a refusal was expected"); return null; }
    }

    /** The call is refused as `kind`, and the reason says `part`. */
    static void refuses(Kind kind, String part, String desc, Call call) {
        DownloadException e = thrown(call);
        if (e == null) { T.ok(false, desc + " (it was not refused)"); return; }
        T.ok(e.kind() == kind && e.getMessage().contains(part),
             e.kind() == kind && e.getMessage().contains(part) ? desc : desc + " (got " + e.kind() + ": " + e.getMessage() + ")");
    }

    static List<String> names(List<CategoryView> list) { return list.stream().map(CategoryView::name).toList(); }
    static List<Long> ids(List<CategoryView> list)     { return list.stream().map(CategoryView::id).toList(); }
    static List<String> folders(List<CategoryView> list) {
        List<String> out = new ArrayList<>();
        for (CategoryView c : list) out.add(c.savePath());
        return out;
    }

    /** The name a new category is stored under when a client sends `name`. */
    static String storedName(String name) {
        return empty().svc.create(d(name, null)).name();
    }

    /** The extensions a new category is stored with when a client sends `extensions`. */
    static List<String> storedExtensions(String... extensions) {
        return empty().svc.create(d("X", null, extensions)).extensions();
    }

    /** The folder a new category is stored with when a client sends `folder`. */
    static String storedFolder(String folder) {
        return empty().svc.create(d("X", folder)).savePath();
    }

    /** Runs the jobs at the same moment. Returns how many succeeded, how many were refused as a conflict and how many
     *  failed in any other way. */
    static int[] race(int n, IntFunction<Call> job) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(n);
        CountDownLatch ready = new CountDownLatch(n);
        CountDownLatch go = new CountDownLatch(1);
        List<Future<Integer>> results = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            Call call = job.apply(i);
            Callable<Integer> task = () -> {
                ready.countDown();
                go.await();
                try { call.run(); return 0; }
                catch (DownloadException e) { return e.kind() == Kind.CONFLICT ? 1 : 2; }
                catch (Throwable t) { return 2; }
            };
            results.add(pool.submit(task));
        }
        ready.await();
        go.countDown();
        int[] tally = new int[3];
        for (Future<Integer> f : results) tally[f.get(60, TimeUnit.SECONDS)]++;
        pool.shutdown();
        return tally;
    }

    static String repeat(String s, int n) { return s.repeat(n); }

    /* ═══ A first start ═══ */

    static void firstStart() throws Exception {
        T.section("A first start makes the default categories");
        Env e = empty();
        T.eq(List.of(), e.svc.list(), "there are none in an empty store, and listing does not make any");
        T.ok(e.svc.seedIfEmpty(), "seeding an empty store says it made them");
        List<CategoryView> list = e.svc.list();
        T.eq(List.of("Video", "Audio", "Documents", "Compressed", "Software", "General"), names(list),
             "six, in the order they are meant to be shown (the store hands them back newest first)");
        T.eq(List.of(1L, 2L, 3L, 4L, 5L, 6L), ids(list), "...with ids that go up");
        T.eq(Arrays.asList("~/Videos", "~/Music", "~/Documents", null, null, null), folders(list),
             "only the first three name a folder: the rest follow the default folder in Settings");
        List<String> none = list.stream().filter(c -> c.extensions().isEmpty()).map(CategoryView::name).toList();
        T.eq(List.of("General"), none, "exactly one has no extensions, and it takes the rest");

        Set<String> seen = new HashSet<>();
        boolean canonical = true, unique = true;
        for (CategoryView c : list) for (String ext : c.extensions()) {
            canonical &= ext.startsWith(".") && ext.equals(ext.toLowerCase(Locale.ROOT)) && ext.length() <= CategoryService.MAX_EXTENSION_CHARS;
            unique &= seen.add(ext);
        }
        T.ok(canonical, "every default extension is lower case, with its dot");
        T.ok(unique, "...and in one category only");
        T.ok(list.get(3).extensions().containsAll(List.of(".gz", ".tar.gz")), "Compressed has .gz and .tar.gz, which the longest match tells apart");

        int saves = e.repo.saves.get();
        T.ok(!e.svc.seedIfEmpty(), "seeding again makes nothing");
        T.eq(saves, e.repo.saves.get(), "...and writes nothing");
        Env mine = empty();
        mine.repo.insert("Mine", null, null);
        T.ok(!mine.svc.seedIfEmpty() && mine.svc.list().size() == 1, "a store that has a category of its own is left as it is");

        Env halfway = empty();
        halfway.repo.failAfter = 3;
        T.ok(failsWith(IllegalStateException.class, halfway.svc::seedIfEmpty), "a store that fails on the fourth of the six is an error");
        T.eq(0L, halfway.repo.count(), "...and none of them is kept, so the next start is a first start again, not a finished one");
        halfway.repo.failAfter = -1;
        T.ok(halfway.svc.seedIfEmpty() && halfway.svc.list().size() == 6, "...and when the store works again, all six are made");

        Method onStart = CategoryService.class.getDeclaredMethod("seedOnStart");
        T.ok(onStart.isAnnotationPresent(PostConstruct.class), "the daemon seeds when it starts: seedOnStart is the @PostConstruct");
        Env started = empty();
        onStart.setAccessible(true);
        onStart.invoke(started.svc);
        T.eq(6, started.svc.list().size(), "...and it makes them");
    }

    static Path seedFile() {
        Path dir = Path.of(System.getProperty("fluxdm.root", "")).toAbsolutePath();
        for (int up = 0; up < 5 && dir != null; up++, dir = dir.getParent()) {
            Path f = dir.resolve("db/seeds/defaults.sql");
            if (Files.isRegularFile(f)) return f;
        }
        return null;
    }

    static void seedsFile() throws IOException {
        T.section("db/seeds/defaults.sql lists the same defaults");
        Path file = seedFile();
        if (file == null) {
            T.ok(false, "db/seeds/defaults.sql was not found (run from the repository, or give -Dfluxdm.root=<repo>)");
            return;
        }
        String sql = Files.readString(file);
        int at = sql.indexOf("INTO categories");
        int end = sql.indexOf(';', at);
        if (!T.ok(at >= 0 && end > at, "it has an INSERT into categories")) return;
        Matcher row = Pattern.compile("\\(\\s*'([^']*)'\\s*,\\s*(NULL|'[^']*')\\s*,\\s*(NULL|'[^']*')\\s*\\)").matcher(sql.substring(at, end));
        List<String> found = new ArrayList<>();
        while (row.find()) {
            String folder = row.group(2).equals("NULL") ? null : row.group(2).replace("'", "");
            String exts = row.group(3).equals("NULL") ? null : row.group(3).replace("'", "");
            found.add(row.group(1) + "|" + folder + "|" + exts);
        }
        List<String> made = new ArrayList<>();
        for (CategoryDraft c : CategoryService.DEFAULTS)
            made.add(c.name() + "|" + c.savePath() + "|" + (c.extensions().isEmpty() ? null : String.join(",", c.extensions())));
        T.eq(made.size(), found.size(), "it has as many as the service makes");
        T.eq(made, found, "...the same names, folders and extensions, in the same order");
    }

    /* ═══ Names ═══ */

    static void names() {
        T.section("Names: one form, nothing invisible, no two the same to the eye");
        T.eq("Movies", storedName("  Movies\t "), "the ends are stripped");
        T.eq("Home Movies", storedName("Home   Movies"), "a run of spaces is one");
        T.eq("Caf\u00e9", storedName("Cafe\u0301"), "a letter and its accent are stored as one letter (NFC)");
        T.eq("A, B \"C\" \uD83D\uDE00", storedName("A, B \"C\" \uD83D\uDE00"), "commas, quotes and emoji are fine");
        T.eq("\u0646\u0627\u0645\u0647\u200c\u0647\u0627", storedName("\u0646\u0627\u0645\u0647\u200c\u0647\u0627"),
             "a zero width non-joiner, which Persian is written with, stays");
        String family = "\uD83D\uDC68\u200d\uD83D\uDC69\u200d\uD83D\uDC67";
        T.eq(family, storedName(family), "...and the zero width joiners of an emoji sequence");
        T.eq("40", String.valueOf(storedName(repeat("a", 40)).length()), "40 characters are allowed");
        T.eq(40, storedName(repeat("\uD83D\uDE00", 40)).codePointCount(0, 80), "...40 emoji, which are 80 UTF-16 units, as well");
        T.eq(40, storedName(repeat("e\u0301", 40)).length(), "...and the length is measured after the letters are put together (80 code points, 40 characters)");

        for (String bad : new String[] {null, "", "   ", "\t \n"})
            refuses(Kind.BAD_REQUEST, "name is required", "no name is refused: " + (bad == null ? "null" : "\"" + bad.strip() + "\""), () -> empty().svc.create(d(bad, null)));
        refuses(Kind.BAD_REQUEST, "too long (at most 40 characters)", "41 characters are refused", () -> empty().svc.create(d(repeat("a", 41), null)));
        refuses(Kind.BAD_REQUEST, "too long", "41 emoji are refused", () -> empty().svc.create(d(repeat("\uD83D\uDE00", 41), null)));

        Object[][] unseen = {
            {"a zero width space", "Vi\u200bdeo"},
            {"a byte order mark", "Video\ufeff"},
            {"a soft hyphen", "Vid\u00adeo"},
            {"a word joiner", "Vid\u2060eo"},
            {"a right-to-left override", "Vid\u202eeo"},
            {"a left-to-right mark", "Video\u200e"},
            {"a tag character", "Video\uDB40\uDC01"},
            {"a non-breaking space in the middle", "Home\u00a0Movies"},
            {"a non-breaking space at the end, which is not stripped", "Video\u00a0"},
            {"an em space", "Home\u2003Movies"},
            {"an ideographic space", "Home\u3000Movies"},
            {"a tab", "Home\tMovies"},
            {"a line feed", "Home\nMovies"},
            {"a line separator", "Home\u2028Movies"},
            {"a null", "Home\u0000Movies"},
            {"a delete", "Home\u007fMovies"},
            {"an escape", "Home\u001bMovies"},
            {"a lone surrogate", "Home\uD800Movies"},
            {"a private-use character", "Home\uE000Movies"},
            {"an unassigned code point", "Home\u0378Movies"},
        };
        for (Object[] u : unseen)
            refuses(Kind.BAD_REQUEST, "control or invisible", "refused: " + u[0], () -> empty().svc.create(d((String) u[1], null)));

        Env e = empty();
        e.svc.create(d("Video", null, ".mp4"));
        String[][] same = {
            {"the letters' case", "video"},
            {"more case", "VIDEO"},
            {"the ends", "  Video  "},
            {"a full-width spelling", "\uFF36\uFF49\uFF44\uFF45\uFF4F"},
        };
        for (String[] s : same)
            refuses(Kind.CONFLICT, "already a category named \"Video\"", "the same name in other " + s[0] + " is taken", () -> e.svc.create(d(s[1], null, ".x1")));
        /* Each of these has an extension of its own, so that what refuses the second one can only be its name: with
           none, the second would be refused as a second category with no extensions, in a message that names the first. */
        String taken = "already a category named \"";
        Env more = empty();
        more.svc.create(d("Caf\u00e9", null, ".c1"));
        refuses(Kind.CONFLICT, taken + "Caf\u00e9\"", "a letter and its accent typed apart is the same name as the letter put together", () -> more.svc.create(d("Cafe\u0301", null, ".c2")));
        Env sharp = empty();
        sharp.svc.create(d("Stra\u00dfe", null, ".s1"));
        refuses(Kind.CONFLICT, taken + "Stra\u00dfe\"", "STRASSE is the same name as Stra\u00dfe", () -> sharp.svc.create(d("STRASSE", null, ".s2")));
        Env sigma = empty();
        sigma.svc.create(d("\u039f\u0394\u039f\u03a3", null, ".g1"));
        refuses(Kind.CONFLICT, taken + "\u039f\u0394\u039f\u03a3\"", "a final sigma is the same name as a capital one", () -> sigma.svc.create(d("\u03bf\u03b4\u03bf\u03c2", null, ".g2")));
        Env joiner = empty();
        joiner.svc.create(d("\u0646\u0627\u0645\u0647\u200c\u0647\u0627", null, ".j1"));
        refuses(Kind.CONFLICT, taken, "a name typed with the joiner and one without it are the same", () -> joiner.svc.create(d("\u0646\u0627\u0645\u0647\u0647\u0627", null, ".j2")));
        Env spaces = empty();
        spaces.svc.create(d("Home Movies", null, ".h1"));
        refuses(Kind.CONFLICT, taken + "Home Movies\"", "two spaces, which a page draws as one, are the same name as one", () -> spaces.svc.create(d("Home  Movies", null, ".h2")));

        Locale machine = Locale.getDefault();
        try {
            Locale.setDefault(Locale.forLanguageTag("tr-TR"));       /* where an I is lower-cased to a dotless i */
            Env turkish = empty();
            turkish.svc.create(d("Video", null, ".v1"));
            refuses(Kind.CONFLICT, taken + "Video\"", "the language of the machine does not change which names are the same (Turkish would not pair i with I)",
                    () -> turkish.svc.create(d("VIDEO", null, ".v2")));
            T.eq(List.of(".tif"), storedExtensions("TIF"), "...nor how an extension is written in lower case (Turkish would make it .t\u0131f)");
            Env row = empty();
            row.repo.insert("Hand", null, ".TIF");
            T.eq(List.of(".tif"), row.svc.list().get(0).extensions(), "...nor how a row written by hand is read");
        } finally {
            Locale.setDefault(machine);
        }
        Env different = empty();
        different.svc.create(d("Video", null, ".v0"));
        T.ok(thrown(() -> different.svc.create(d("Videos", null, ".v1"))) == null, "a name that merely starts like another is a different name");
        T.ok(thrown(() -> different.svc.create(d("\u0412ideo", null, ".v2"))) == null, "a look-alike from another alphabet (Cyrillic \u0412) is a different name: that is not told apart");

        for (String name : new String[] {"Video", "Caf\u00e9", "Home  Movies", family, "Vid\u0065\u0301o"}) {
            String once = storedName(name);
            T.eq(once, storedName(once), "what is stored is stored again as it is: " + once);
        }
    }

    /* ═══ Folders ═══ */

    static void folders() {
        T.section("Folders: empty, ~, ~/..., or absolute; no trailing slash; not the root");
        for (String none : new String[] {null, "", "   ", "\t"})
            T.eq(null, storedFolder(none), "no folder for " + (none == null ? "null" : "\"" + none.strip() + "\""));
        T.eq("~", storedFolder("~"), "~ is the home folder");
        T.eq("~", storedFolder("~/"), "...also with a slash after it");
        T.eq("~/Videos", storedFolder("~/Videos"), "~/Videos stays");
        T.eq("~/Videos", storedFolder("~/Videos/"), "a trailing slash goes");
        T.eq("~/Videos", storedFolder("~/Videos///"), "...however many");
        T.eq("/srv/media", storedFolder("/srv/media/"), "an absolute path stays, without the slash");
        T.eq("/srv", storedFolder("  /srv  "), "the ends are stripped");
        T.eq("~/a//b/../c", storedFolder("~/a//b/../c"), "the inside of a path is left as it is: the daemon normalizes the file's path when it is started");
        T.eq("/caf\u00e9", storedFolder("/caf\u00e9"), "a folder may be in any alphabet");

        for (String bad : new String[] {"Videos", "./Videos", "../Videos", "~user/Videos", "C:\\Videos", "\\\\server\\share", "~Videos"})
            refuses(Kind.BAD_REQUEST, "absolute path (start with / or ~/)", "a folder that is not absolute is refused: " + bad, () -> empty().svc.create(d("X", bad)));
        for (String bad : new String[] {"/a\nb", "/a\u0000b", "/a\u007fb", "~/a\tb"})
            refuses(Kind.BAD_REQUEST, "control characters", "a control character is refused: " + bad.replaceAll("\\p{Cntrl}", "?"), () -> empty().svc.create(d("X", bad)));
        refuses(Kind.BAD_REQUEST, "root of the disk", "/ is refused", () -> empty().svc.create(d("X", "/")));
        refuses(Kind.BAD_REQUEST, "root of the disk", "...and so is // after its slashes are gone", () -> empty().svc.create(d("X", "//")));

        T.eq(512, storedFolder("/" + repeat("a", 511)).length(), "512 bytes are allowed");
        refuses(Kind.BAD_REQUEST, "too long (at most 512 bytes)", "513 are refused", () -> empty().svc.create(d("X", "/" + repeat("a", 512))));
        T.eq(256, storedFolder("/" + repeat("\u00e9", 255)).length(), "255 two-byte letters (511 bytes) are allowed");
        refuses(Kind.BAD_REQUEST, "too long", "256 (513 bytes, in 257 characters) are refused: the limit counts bytes, as the core does", () -> empty().svc.create(d("X", "/" + repeat("\u00e9", 256))));
        T.eq(512, storedFolder("/" + repeat("a", 511) + "///").length(), "the slashes that go do not count");
    }

    /* ═══ Extensions ═══ */

    static void extensions() {
        T.section("Extensions: one form, a list, each in one category");
        for (String form : new String[] {"mp4", "MP4", ".mp4", ".MP4", "*.mp4", "*.MP4", "  .mp4  ", " *.Mp4"})
            T.eq(List.of(".mp4"), storedExtensions(form), "\"" + form + "\" is .mp4");
        T.eq(List.of(".tar.gz"), storedExtensions("tar.gz"), "tar.gz is .tar.gz");
        T.eq(List.of(".tar.gz"), storedExtensions("*.TAR.GZ"), "*.TAR.GZ is .tar.gz");
        T.eq(List.of(".b", ".a"), storedExtensions("b", "a", "B", ".A"), "a repeat is dropped and the order is the order sent");
        T.eq(List.of(".mp4"), storedExtensions("", "  ", "mp4"), "blank entries are skipped");
        T.eq(List.of(), storedExtensions(), "none is none");
        T.eq(List.of(), empty().svc.create(new CategoryDraft("X", null, null)).extensions(), "...and so is no list at all");
        T.eq(List.of(".caf\u00e9"), storedExtensions("CAF\u00c9"), "letters of any alphabet are allowed");
        T.eq(List.of(".caf\u00e9"), storedExtensions("cafe\u0301"), "...and a letter with its accent typed apart is stored as one letter (NFC)");
        T.eq(List.of(".\u65e5\u672c"), storedExtensions("\u65e5\u672c"), "...Chinese ones too");
        T.eq(List.of(".c++", ".a-b_c", ".7z", ".1.2"), storedExtensions("c++", "a-b_c", "7z", "1.2"), "digits, - _ + and single dots are allowed");
        T.eq(List.of(".i\u0307"), storedExtensions("\u0130"), "a capital I with a dot is lower-cased as the Java library does it");

        refuses(Kind.BAD_REQUEST, "list of text", "an entry that is null is refused", () -> empty().svc.create(d("X", null, "mp4", null)));
        for (String bad : new String[] {"a b", "a/b", "a\\b", "a,b", "a*b", "a?", ".", "..", "...", "..mp4", "a..b", "a.", ".a.", "a\u0000", "a\u200bb", "\uD83D\uDE00", "a:b", "a;b", "\"a\"", "a'b"})
            refuses(Kind.BAD_REQUEST, "is not valid", "refused: " + bad.replaceAll("\\p{Cntrl}", "?"), () -> empty().svc.create(d("X", null, bad)));
        T.eq(24, storedExtensions("." + repeat("a", 23)).get(0).length(), "24 characters, the dot included, are allowed");
        refuses(Kind.BAD_REQUEST, "too long (at most 24 characters)", "25 are refused", () -> empty().svc.create(d("X", null, "." + repeat("a", 24))));
        String astral = "\uD840\uDC00";      /* U+20000, a Chinese letter outside the Basic Multilingual Plane: two UTF-16 units, one character */
        T.ok(thrown(() -> empty().svc.create(d("X", null, repeat(astral, 23)))) == null, "an extension is measured in characters, not UTF-16 units: 23 such letters and the dot are 24");
        refuses(Kind.BAD_REQUEST, "too long (at most 24 characters)", "...and 24 of them are too long", () -> empty().svc.create(d("X", null, repeat(astral, 24))));
        String garbage = repeat("a b", 100);
        DownloadException cut = thrown(() -> empty().svc.create(d("X", null, garbage)));
        T.ok(cut != null && cut.getMessage().contains("\u2026") && cut.getMessage().length() < 150, "a long entry is cut short in the message that names it");
        DownloadException clean = thrown(() -> empty().svc.create(d("X", null, "a\nb")));
        T.ok(clean != null && !clean.getMessage().contains("\n"), "...and a control character in it is not echoed");

        List<String> sixtyFour = new ArrayList<>();
        for (int i = 0; i < 64; i++) sixtyFour.add(".e" + i);
        T.eq(64, empty().svc.create(new CategoryDraft("X", null, sixtyFour)).extensions().size(), "64 extensions are allowed");
        List<String> sixtyFive = new ArrayList<>(sixtyFour);
        sixtyFive.add(".e64");
        refuses(Kind.BAD_REQUEST, "at most 64 extensions", "65 are refused", () -> empty().svc.create(new CategoryDraft("X", null, sixtyFive)));
        List<String> repeated = new ArrayList<>(sixtyFour);
        repeated.add(".E0");
        T.eq(64, empty().svc.create(new CategoryDraft("X", null, repeated)).extensions().size(), "...but the repeats are not counted");

        for (String[] list : new String[][] {{"MP4", "*.mkv"}, {"\u0130", "CAF\u00c9"}, {"tar.gz", "c++"}}) {
            List<String> once = storedExtensions(list);
            T.eq(once, storedExtensions(once.toArray(new String[0])), "what is stored is stored again as it is: " + once);
        }

        T.section("Each extension is in one category only, and one category has none");
        Env e = empty();
        e.svc.create(d("Video", null, ".mp4", ".mkv"));
        refuses(Kind.CONFLICT, "extension .mp4 is already in the category \"Video\"", "an extension another category has is refused", () -> e.svc.create(d("Clips", null, "mp4")));
        refuses(Kind.CONFLICT, "\"Video\"", "...in whatever form it is sent", () -> e.svc.create(d("Clips", null, "*.MKV")));
        refuses(Kind.CONFLICT, ".mkv", "...as one of several", () -> e.svc.create(d("Clips", null, "avi", "mkv")));
        T.ok(thrown(() -> e.svc.create(d("Zips", null, ".gz"))) == null && thrown(() -> e.svc.create(d("Tarballs", null, ".tar.gz"))) == null,
             ".gz in one category and .tar.gz in another are different extensions");
        CategoryView video = e.svc.list().get(0);
        T.ok(thrown(() -> e.svc.update(video.id(), d("Video", null, ".mp4", ".mkv", ".avi"))) == null, "a category may send its own extensions again");
        T.ok(thrown(() -> e.svc.update(video.id(), d("Video", null, ".mkv"))) == null, "...and give one up");
        T.ok(thrown(() -> e.svc.create(d("Clips", null, ".mp4"))) == null, "...and then another may have it");

        Env rest = empty();
        rest.svc.create(d("General", null));
        refuses(Kind.CONFLICT, "\"General\" already takes the files that fit no other category", "a second category with no extensions is refused", () -> rest.svc.create(d("Other", null)));
        refuses(Kind.CONFLICT, "only one category can have no extensions", "...also for an empty list", () -> rest.svc.create(d("Other", null, "", "  ")));
        T.ok(thrown(() -> rest.svc.create(d("Video", null, ".mp4"))) == null, "one that has extensions is fine");
        CategoryView mp4 = rest.svc.list().get(1);
        refuses(Kind.CONFLICT, "\"General\"", "a category that is changed to have none is refused as well", () -> rest.svc.update(mp4.id(), d("Video", null)));
        CategoryView general = rest.svc.list().get(0);
        T.ok(thrown(() -> rest.svc.update(general.id(), d("General", "~/Downloads"))) == null, "...but the one with none may be changed and keep having none");
        rest.svc.delete(general.id());
        T.ok(thrown(() -> rest.svc.update(mp4.id(), d("Video", null))) == null, "...and once it is gone another may take the rest");
    }

    /* ═══ Making, changing, deleting ═══ */

    static void lifecycle() {
        T.section("Making, changing and deleting a category");
        Env e = empty();
        CategoryView made = e.svc.create(d("  Video ", "~/Videos/", "MP4", "*.mkv"));
        T.eq(new CategoryView(1L, "Video", "~/Videos", List.of(".mp4", ".mkv")), made, "a new category comes back as it is stored, with an id");
        T.eq(List.of(made), e.svc.list(), "...and is in the list");
        Category row = e.repo.row(1);
        T.eq("Video", row.getName(), "the row has the name");
        T.eq("~/Videos", row.getSavePath(), "...the folder");
        T.eq(".mp4,.mkv", row.getExtensions(), "...and the extensions, comma-separated in their one form");
        CategoryView second = e.svc.create(d("General", "", "  "));
        T.eq(2L, second.id(), "the next id is the next");
        T.eq(null, e.repo.row(2).getSavePath(), "a category with no folder is stored with none (null)");
        T.eq(null, e.repo.row(2).getExtensions(), "...and with no extensions (null)");
        T.eq(null, second.savePath(), "...and shown that way");

        int saves = e.repo.saves.get();
        CategoryView changed = e.svc.update(1, d("Films", "/srv/films", "mp4"));
        T.eq(new CategoryView(1L, "Films", "/srv/films", List.of(".mp4")), changed, "a change replaces the name, the folder and the extensions");
        T.eq(saves + 1, e.repo.saves.get(), "...with one write");
        T.eq(".mp4", e.repo.row(1).getExtensions(), "...to the store");
        T.eq(List.of("Films", "General"), names(e.svc.list()), "the order is the order they were made in");
        T.eq(null, e.svc.update(1, d("Films", null, "mp4")).savePath(), "a change can take the folder away");
        T.eq("VIDEO", e.svc.update(1, d("VIDEO", null, "mp4")).name(), "a category may change the case of its own name");

        refuses(Kind.NOT_FOUND, "no category with id 99", "changing one that is not there is a 404", () -> e.svc.update(99, d("X", null)));
        refuses(Kind.NOT_FOUND, "no category with id 0", "...also for id 0", () -> e.svc.update(0, d("X", null)));
        refuses(Kind.NOT_FOUND, "no category with id -1", "...and for a negative one", () -> e.svc.update(-1, d("X", null)));
        refuses(Kind.NOT_FOUND, "no category with id 99", "deleting one that is not there is a 404", () -> e.svc.delete(99));
        refuses(Kind.NOT_FOUND, "no category with id 99", "...and it comes before the body is looked at", () -> e.svc.update(99, d(null, "nope", "a b")));
        refuses(Kind.BAD_REQUEST, "a category is required", "no category at all is a 400", () -> e.svc.create(null));
        refuses(Kind.BAD_REQUEST, "a category is required", "...for a change as well", () -> e.svc.update(1, null));

        int deletes = e.repo.deletes.get();
        e.svc.delete(1);
        T.eq(List.of("General"), names(e.svc.list()), "deleting removes that one and no other");
        Env third = defaults();
        third.svc.delete(3);
        T.eq(List.of("Video", "Audio", "Compressed", "Software", "General"), names(third.svc.list()), "...whichever one it is: deleting the third leaves the other five");
        T.eq(deletes + 1, e.repo.deletes.get(), "...with one delete");
        refuses(Kind.NOT_FOUND, "no category with id 99", "an id that is not there is a 404 even when only one category is left", () -> e.svc.delete(99));
        refuses(Kind.CONFLICT, "at least one category", "the last one cannot be deleted", () -> e.svc.delete(2));
        T.eq(1, e.svc.list().size(), "...and is still there");
        e.svc.create(d("Video", null, ".mp4"));
        e.svc.delete(2);
        T.eq(List.of("Video"), names(e.svc.list()), "once there is another, it can be");
        T.eq(3L, e.svc.list().get(0).id(), "ids are not handed out again");

        T.section("A refused request leaves things as they were");
        Env k = defaults();
        List<CategoryView> before = k.svc.list();
        int writes = k.repo.saves.get();
        Call[] refused = {
            () -> k.svc.update(1, d(null, "~/Videos")),
            () -> k.svc.update(1, d("Vid\u200beo", "~/Videos")),
            () -> k.svc.update(1, d("Video", "Videos")),
            () -> k.svc.update(1, d("Video", "~/Videos", "mp4", "a b")),
            () -> k.svc.update(1, d("audio", "~/Videos", ".mp4")),
            () -> k.svc.update(1, d("Video", "~/Videos", ".mp3")),
            () -> k.svc.update(1, d("Video", "~/Videos")),
            () -> k.svc.create(d("Audio", null, ".x1")),
            () -> k.svc.create(d("Clips", null, ".mp4")),
            () -> k.svc.create(d("Clips", null)),
            () -> k.svc.delete(99),
        };
        for (Call call : refused) T.ok(thrown(call) != null, "refused");
        T.eq(before, k.svc.list(), "none of the eleven changed a category");
        T.eq(writes, k.repo.saves.get(), "...or wrote anything");

        e.repo.failSaves = true;
        List<CategoryView> then = e.svc.list();
        T.ok(failsWith(IllegalStateException.class, () -> e.svc.create(d("New", null, ".n1"))), "a store that cannot write is an error, not a category");
        T.ok(failsWith(IllegalStateException.class, () -> e.svc.update(3, d("Changed", "/x", ".c1"))), "...for a change too");
        e.repo.failSaves = false;
        T.eq(then, e.svc.list(), "...and nothing was changed: a change made to a category that was not saved is lost");
        Env full = defaults();
        full.repo.failSaves = true;
        T.ok(failsWith(IllegalStateException.class, () -> full.svc.delete(3)), "a store that cannot delete is an error too");
        full.repo.failSaves = false;
        T.eq(6, full.svc.list().size(), "...and the category is still there");

        T.section("A row written by hand");
        Env hand = empty();
        hand.repo.insert("Hand", "  ", ".MP4, .Mkv ,,mov,.MOV");
        CategoryView seen = hand.svc.list().get(0);
        T.eq(null, seen.savePath(), "a blank folder is no folder");
        T.eq(List.of(".mp4", ".mkv", ".mov"), seen.extensions(), "its extensions are read as lower case, with a dot, without blanks and repeats");
        refuses(Kind.CONFLICT, "\"Hand\"", "...and what it has is taken", () -> hand.svc.create(d("Clips", null, "mkv")));
        Env twin = empty();
        twin.repo.insert("First", null, ".dup");
        twin.repo.insert("Second", null, ".dup,.other");
        refuses(Kind.CONFLICT, "already in the category \"First\"", "an extension that two rows both have is said to be in the first of them", () -> twin.svc.create(d("Third", null, "dup")));
    }

    static boolean failsWith(Class<? extends Throwable> type, Call call) {
        try { call.run(); return false; }
        catch (Throwable t) { return type.isInstance(t); }
    }

    /* ═══ Limits ═══ */

    static void limits() {
        T.section("At most 64 categories");
        Env e = empty();
        for (int i = 0; i < CategoryService.MAX_CATEGORIES; i++) e.svc.create(d("Category " + i, null, ".e" + i));
        T.eq(64, e.svc.list().size(), "64 can be made");
        refuses(Kind.CONFLICT, "already 64 categories", "the 65th is refused", () -> e.svc.create(d("One more", null, ".more")));
        T.eq(64, e.svc.list().size(), "...and nothing was added");
        T.ok(thrown(() -> e.svc.update(1, d("Renamed", "~/x", ".e0"))) == null, "a category can still be changed at the limit");
        e.svc.delete(64);
        T.ok(thrown(() -> e.svc.create(d("One more", null, ".more"))) == null, "once one is deleted another can be made");
    }

    /* ═══ Requests at the same moment ═══ */

    static void concurrency() throws Exception {
        T.section("Requests at the same moment, against a store that takes its time");
        Env same = empty();
        same.repo.writeDelayMs = 25;
        int[] tally = race(12, i -> () -> same.svc.create(d("Video", null, ".v" + i)));
        T.eq(1, tally[0], "twelve requests for a category named Video: one is made");
        T.eq(11, tally[1], "...and eleven are refused as a conflict");
        T.eq(1, same.svc.list().size(), "...and one is stored");

        Env ext = empty();
        ext.repo.writeDelayMs = 25;
        tally = race(12, i -> () -> ext.svc.create(d("Name " + i, null, ".mp4")));
        T.eq(1, tally[0], "twelve different names with the same extension: one is made");
        T.eq(11, tally[1], "...and eleven are refused");

        Env rest = empty();
        rest.repo.writeDelayMs = 25;
        tally = race(12, i -> () -> rest.svc.create(d("Name " + i, null)));
        T.eq(1, tally[0], "twelve categories with no extensions: one is made");
        T.eq(11, tally[1], "...and eleven are refused");

        Env cap = empty();
        for (int i = 0; i < 60; i++) cap.svc.create(d("Category " + i, null, ".e" + i));
        cap.repo.writeDelayMs = 25;
        tally = race(12, i -> () -> cap.svc.create(d("Racer " + i, null, ".r" + i)));
        T.eq(4, tally[0], "twelve requests with 60 categories there: four are made, to 64");
        T.eq(8, tally[1], "...and eight are refused");
        T.eq(64, cap.svc.list().size(), "...and there are 64");

        Env last = empty();
        last.svc.create(d("One", null, ".one"));
        last.svc.create(d("Two", null, ".two"));
        last.repo.writeDelayMs = 25;
        tally = race(2, i -> () -> last.svc.delete(i + 1));
        T.eq(1, tally[0], "two deletes of the last two categories: one goes through");
        T.eq(1, tally[1], "...and one is refused, so that there is never none");
        T.eq(1, last.svc.list().size(), "...one is left");

        Env swap = empty();
        swap.svc.create(d("A", null, ".a"));
        swap.svc.create(d("B", null, ".b"));
        swap.repo.writeDelayMs = 25;
        tally = race(2, i -> () -> swap.svc.update(i + 1, d("Same name", null, ".x" + i)));
        T.eq(1, tally[0], "two categories renamed to the same name at once: one is renamed");
        T.eq(1, tally[1], "...and one is refused");
    }

    /* ═══ What Spring reads ═══ */

    static void wiring() throws Exception {
        T.section("What Spring reads off the classes");
        T.ok(CategoryService.class.isAnnotationPresent(Service.class), "CategoryService is a @Service");
        T.ok(CategoryRepository.class.isAnnotationPresent(Repository.class), "CategoryRepository is a @Repository");
        T.eq(1, CategoryService.class.getConstructors().length, "CategoryService has one public constructor, which Spring fills in");
        T.eq(List.of(CategoryRepository.class), Arrays.asList(CategoryService.class.getConstructors()[0].getParameterTypes()), "...taking the repository");
        T.eq(List.of(CategoryService.class), Arrays.asList(CategoryController.class.getConstructors()[0].getParameterTypes()), "the controller takes the service");

        T.ok(CategoryController.class.isAnnotationPresent(RestController.class), "CategoryController is a @RestController");
        T.eq(List.of("/api/categories"), Arrays.asList(CategoryController.class.getAnnotation(RequestMapping.class).value()), "...at /api/categories");
        Map<String, Method> methods = new java.util.TreeMap<>();
        int mapped = 0;
        for (Method m : CategoryController.class.getDeclaredMethods()) {
            methods.put(m.getName(), m);
            if (m.isAnnotationPresent(GetMapping.class) || m.isAnnotationPresent(PostMapping.class)
                || m.isAnnotationPresent(PutMapping.class) || m.isAnnotationPresent(DeleteMapping.class)) mapped++;
        }
        T.eq(4, mapped, "it has four endpoints and no other");
        T.ok(methods.get("getAll").isAnnotationPresent(GetMapping.class) && methods.get("getAll").getAnnotation(GetMapping.class).value().length == 0, "GET /api/categories lists");
        T.ok(methods.get("create").isAnnotationPresent(PostMapping.class) && methods.get("create").getAnnotation(PostMapping.class).value().length == 0, "POST /api/categories makes one");
        T.ok(methods.get("create").getParameters()[0].isAnnotationPresent(RequestBody.class), "...from the body");
        T.eq(List.of("/{id}"), Arrays.asList(methods.get("update").getAnnotation(PutMapping.class).value()), "PUT /api/categories/{id} changes one");
        T.ok(methods.get("update").getParameters()[0].isAnnotationPresent(PathVariable.class) && methods.get("update").getParameters()[1].isAnnotationPresent(RequestBody.class),
             "...the id from the path and the rest from the body");
        T.eq(List.of("/{id}"), Arrays.asList(methods.get("delete").getAnnotation(DeleteMapping.class).value()), "DELETE /api/categories/{id} deletes one");
        T.ok(methods.get("delete").getParameters()[0].isAnnotationPresent(PathVariable.class), "...the id from the path");
        T.eq(long.class, methods.get("update").getParameters()[0].getType(), "an id that is not a number is not an id (the path variable is a long)");

        Env e = defaults();
        CategoryController controller = new CategoryController(e.svc);
        T.eq(e.svc.list(), controller.getAll(), "the controller lists what the service lists");
        CategoryView made = controller.create(d("Photos", "~/Pictures", "jpg", "png"));
        T.eq(new CategoryView(7L, "Photos", "~/Pictures", List.of(".jpg", ".png")), made, "...makes what it is given");
        T.eq("Pictures", controller.update(7, d("Pictures", "~/Pictures", "jpg")).name(), "...changes it");
        controller.delete(7);
        T.eq(6, controller.getAll().size(), "...and deletes it");

        T.eq(List.of("name", "savePath", "extensions"), Arrays.stream(CategoryDraft.class.getRecordComponents()).map(RecordComponent::getName).toList(),
             "a request holds a name, a folder and extensions, and no id that could replace another category");
        T.eq(List.of("id", "name", "savePath", "extensions"), Arrays.stream(CategoryView.class.getRecordComponents()).map(RecordComponent::getName).toList(),
             "an answer holds those and the id");

        T.section("What a refusal becomes");
        ApiExceptionHandler handler = new ApiExceptionHandler();
        ResponseEntity<Map<String, String>> bad = handler.handle(thrown(() -> defaults().svc.create(d("", null))));
        T.eq(HttpStatus.BAD_REQUEST, bad.getStatusCode(), "a request that is wrong is a 400");
        T.eq("name is required", bad.getBody().get("error"), "...with the reason as {\"error\": ...}");
        T.eq(HttpStatus.NOT_FOUND, handler.handle(thrown(() -> defaults().svc.delete(99))).getStatusCode(), "a category that is not there is a 404");
        T.eq(HttpStatus.CONFLICT, handler.handle(thrown(() -> defaults().svc.create(d("video", null, ".x1")))).getStatusCode(), "a request that clashes with the others is a 409");
    }

    public static void main(String[] args) throws Exception {
        firstStart();
        seedsFile();
        names();
        folders();
        extensions();
        lifecycle();
        limits();
        concurrency();
        wiring();
        System.exit(T.finish("CategoryServiceTest"));
    }
}
