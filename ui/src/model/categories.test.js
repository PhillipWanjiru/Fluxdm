import { categoryFinder, categoryFromDaemon, countByCategory, folderFor, inCategory } from "./categories";
import { daemonCategories, daemonCategory } from "../testing/fixtures";

const categories = () => daemonCategories().map(categoryFromDaemon);
const make = (...specs) => specs.map(([id, name, extensions]) => categoryFromDaemon(daemonCategory({ id, name, extensions })));
/* The name of the category that a file name is in, or null. */
const nameOf = (file, list = categories()) => {
  const found = categoryFinder(list)(file);
  return found && found.name;
};

describe("categoryFromDaemon", () => {
  test("reads a category as the UI model: the daemon's savePath is the folder", () => {
    expect(categoryFromDaemon(daemonCategory({ id: 4, name: "Compressed", savePath: "~/Archives", extensions: [".zip", ".7z"] }))).toEqual({
      id: 4, name: "Compressed", folder: "~/Archives", extensions: [".zip", ".7z"],
    });
  });

  test("a category with no folder has null, whether the daemon sent null, nothing or an empty text", () => {
    for (const savePath of [null, undefined, ""]) {
      expect(categoryFromDaemon(daemonCategory({ savePath })).folder).toBeNull();
    }
  });

  test("reads what is wrong with the data as little as it can: only text extensions are kept, and none is none", () => {
    expect(categoryFromDaemon(daemonCategory({ extensions: [".a1", 5, null, "", ".b2", {}] })).extensions).toEqual([".a1", ".b2"]);
    expect(categoryFromDaemon(daemonCategory({ extensions: null })).extensions).toEqual([]);
    expect(categoryFromDaemon(daemonCategory({ extensions: "mp4" })).extensions).toEqual([]);
    expect(categoryFromDaemon(daemonCategory({ name: 7 })).name).toBe("");
    expect(categoryFromDaemon(null)).toEqual({ id: NaN, name: "", folder: null, extensions: [] });
  });
});

describe("which category a file name is in", () => {
  test("the extension decides", () => {
    expect(nameOf("film.mp4")).toBe("Video");
    expect(nameOf("film.mkv")).toBe("Video");
    expect(nameOf("song.flac")).toBe("Audio");
    expect(nameOf("paper.pdf")).toBe("Documents");
    expect(nameOf("backup.zip")).toBe("Compressed");
    expect(nameOf("ubuntu-24.04.iso")).toBe("Software");
  });

  test("the case of the letters does not", () => {
    expect(nameOf("FILM.MP4")).toBe("Video");
    expect(nameOf("Film.Mkv")).toBe("Video");
  });

  test("neither does how an accent was typed, in the name or in the category", () => {
    const list = make([1, "Cafe", [".café"]], [2, "Rest", []]);
    expect(nameOf("menu.café", list)).toBe("Cafe"); /* e and an accent apart, where the category has the one letter */
    expect(nameOf("menu.café", list)).toBe("Cafe");
    const apart = make([1, "Cafe", [".café"]], [2, "Rest", []]);
    expect(nameOf("menu.café", apart)).toBe("Cafe"); /* and the other way round */
  });

  test("the longest extension that ends the name wins: a.tar.gz is .tar.gz's, not .gz's", () => {
    const together = make([1, "Compressed", [".gz"]], [2, "Tarballs", [".tar.gz"]], [3, "Rest", []]);
    expect(nameOf("a.tar.gz", together)).toBe("Tarballs");
    expect(nameOf("a.b.tar.gz", together)).toBe("Tarballs");
    expect(nameOf("a.gz", together)).toBe("Compressed");
    expect(nameOf("a.tar.xz.gz", together)).toBe("Compressed");
    /* whichever comes first in the list */
    const reversed = make([2, "Tarballs", [".tar.gz"]], [1, "Compressed", [".gz"]], [3, "Rest", []]);
    expect(nameOf("a.tar.gz", reversed)).toBe("Tarballs");
    expect(nameOf("a.gz", reversed)).toBe("Compressed");
  });

  test("a name that is only an extension is a hidden file, and has none", () => {
    expect(nameOf(".mp4")).toBe("General");
    expect(nameOf(".MP4")).toBe("General");
    expect(nameOf(".mp4", categories().filter((c) => c.name !== "General"))).toBeNull();
  });

  test("a hidden file that has an extension of its own is in that one", () => {
    expect(nameOf(".notes.pdf")).toBe("Documents");
    expect(nameOf("..mp4")).toBe("Video");
  });

  test("a file that fits no extension goes to the category with no extensions", () => {
    expect(nameOf("e.bin")).toBe("General");
    expect(nameOf("README")).toBe("General");
    expect(nameOf("notmp4")).toBe("General"); /* ends like the extension, but is not one */
    expect(nameOf("film.mp4.part")).toBe("General");
    expect(nameOf("archive.zip.")).toBe("General");
    expect(nameOf("file.")).toBe("General");
    expect(nameOf("")).toBe("General");
  });

  test("with no category that takes the rest, a file that fits none is in none", () => {
    const withoutRest = categories().filter((c) => c.name !== "General");
    expect(nameOf("e.bin", withoutRest)).toBeNull();
    expect(nameOf("README", withoutRest)).toBeNull();
    expect(nameOf("film.mp4", withoutRest)).toBe("Video");
  });

  test("with no categories at all, a file is in none", () => {
    expect(nameOf("film.mp4", [])).toBeNull();
  });

  test("an extension that two categories have belongs to the first, and the first with none takes the rest", () => {
    const list = make([1, "First", [".dup"]], [2, "Second", [".dup"]], [3, "RestA", []], [4, "RestB", []]);
    expect(nameOf("a.dup", list)).toBe("First");
    expect(nameOf("a.other", list)).toBe("RestA");
  });

  test("a category written by hand, with capitals or without its dot, still matches", () => {
    const list = make([1, "Hand", ["MP4", ".Mkv"]]);
    expect(nameOf("a.mp4", list)).toBe("Hand");
    expect(nameOf("a.mkv", list)).toBe("Hand");
  });

  test("what a server may call a file does not find something that is not there: names that are properties of an object", () => {
    for (const hostile of ["constructor", "__proto__", "toString", "hasOwnProperty", "a.constructor", "a.__proto__", ".constructor", "valueOf.toString"]) {
      expect(nameOf(hostile)).toBe("General");
    }
    const odd = make([1, "Odd", [".__proto__", ".constructor"]], [2, "Rest", []]);
    expect(nameOf("a.__proto__", odd)).toBe("Odd");
    expect(nameOf("a.constructor", odd)).toBe("Odd");
    expect(nameOf("a.toString", odd)).toBe("Rest");
  });

  test("a very long name is no harder: only its dots are looked at", () => {
    const long = `${"a.".repeat(50000)}mp4`;
    expect(nameOf(long)).toBe("Video");
    expect(nameOf("x".repeat(100000))).toBe("General");
  });

  test("an extension longer than any category has is not looked up", () => {
    expect(nameOf(`a.${"b".repeat(5000)}`)).toBe("General");
  });
});

describe("countByCategory", () => {
  const files = (...names) => names.map((name) => ({ name }));

  test("counts the downloads of each category, in the order of the categories, with 0 for one that has none", () => {
    const rows = countByCategory(files("a.mp4", "b.mkv", "c.pdf", "d.zip", "e.tar.gz", "f.bin"), categories());
    expect(rows.map((r) => [r.category.name, r.count])).toEqual([
      ["Video", 2], ["Audio", 0], ["Documents", 1], ["Compressed", 2], ["Software", 0], ["General", 1],
    ]);
  });

  test("a download in no category is counted nowhere", () => {
    const withoutRest = categories().filter((c) => c.name !== "General");
    const rows = countByCategory(files("a.mp4", "f.bin"), withoutRest);
    expect(rows.reduce((sum, r) => sum + r.count, 0)).toBe(1);
  });

  test("hands back the categories themselves, and changes nothing it was given", () => {
    const list = categories();
    const frozen = Object.freeze(files("a.mp4"));
    const rows = countByCategory(frozen, Object.freeze(list));
    expect(rows[0].category).toBe(list[0]);
  });

  test("no downloads is zero in every category, and no categories is no rows", () => {
    expect(countByCategory([], categories()).every((r) => r.count === 0)).toBe(true);
    expect(countByCategory(files("a.mp4"), [])).toEqual([]);
  });
});

describe("inCategory", () => {
  test("is a function for filter() that keeps the downloads of one category", () => {
    const keep = inCategory(categories(), 4);
    const files = ["a.zip", "b.mp4", "c.tar.gz", "d.bin"].map((name) => ({ name }));
    expect(files.filter(keep).map((f) => f.name)).toEqual(["a.zip", "c.tar.gz"]);
  });

  test("the category that takes the rest keeps what fits no other", () => {
    const keep = inCategory(categories(), 6);
    expect(["a.zip", "d.bin", "README"].filter((name) => keep({ name }))).toEqual(["d.bin", "README"]);
  });

  test("a category that is not there keeps nothing", () => {
    const keep = inCategory(categories(), 99);
    expect(["a.zip", "d.bin"].some((name) => keep({ name }))).toBe(false);
  });
});

describe("where a file is offered to go", () => {
  const withFolders = (...specs) =>
    specs.map(([id, name, savePath, extensions]) => categoryFromDaemon(daemonCategory({ id, name, savePath, extensions })));
  const offer = (file, list = categories(), fallback = "~/Downloads") => folderFor(categoryFinder(list), file, fallback);

  test("is the folder of the category the name is in, and that category", () => {
    const list = categories();
    expect(offer("film.mp4", list)).toEqual({ folder: "~/Videos", category: list[0] });
    expect(offer("song.FLAC", list)).toEqual({ folder: "~/Music", category: list[1] });
    expect(offer("paper.pdf", list).category).toBe(list[2]); /* the one in the list, not a copy of it */
  });

  test("is the fallback, and no category, when the category has no folder", () => {
    expect(offer("backup.zip")).toEqual({ folder: "~/Downloads", category: null });
    expect(offer("a.tar.gz", categories(), "/data/dl")).toEqual({ folder: "/data/dl", category: null });
    expect(offer("setup.iso").category).toBeNull();
  });

  test("is the fallback when no category takes the name", () => {
    const onlyVideo = withFolders([1, "Video", "~/Videos", [".mp4"]]);
    expect(offer("readme.txt", onlyVideo)).toEqual({ folder: "~/Downloads", category: null });
    expect(offer("film.mp4", [])).toEqual({ folder: "~/Downloads", category: null });
  });

  test("is the folder of the category that takes the rest, for a file that fits no extension", () => {
    const list = withFolders([1, "Video", "~/Videos", [".mp4"]], [2, "Misc", "~/Misc", []]);
    expect(offer("readme", list)).toEqual({ folder: "~/Misc", category: list[1] });
    expect(offer("film.mp4.part", list)).toEqual({ folder: "~/Misc", category: list[1] });
  });

  test("is the fallback for a name that is not there yet, though the category that takes the rest has a folder", () => {
    const list = withFolders([1, "Misc", "~/Misc", []]);
    expect(offer("", list)).toEqual({ folder: "~/Downloads", category: null });
  });

  test("gives the fallback back as it was given, even an empty one", () => {
    expect(offer("x.bin", [], "")).toEqual({ folder: "", category: null });
  });

  test("gives the folder as it was written", () => {
    const list = withFolders([1, "Video", "~/Videos/", [".mp4"]]);
    expect(offer("a.mp4", list).folder).toBe("~/Videos/");
  });
});
