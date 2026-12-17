import {
  MAX_CATEGORIES,
  MAX_EXTENSIONS,
  MAX_EXTENSION_CHARS,
  MAX_FOLDER_BYTES,
  MAX_NAME_CHARS,
  categoryToDaemon,
  draftFromCategory,
  splitExtensions,
  strip,
  takesOver,
  validateCategory,
} from "./categoryEdit";

const blank = { name: "Video", folder: "", extensions: "" };
const check = (over) => validateCategory({ ...blank, ...over });
const refused = (over) => check(over);
const accepted = (over) => expect(check(over)).toBeNull();

const NAME_CHARS = "The name cannot contain control or invisible characters, or any space but the ordinary one.";
const NAME_REQUIRED = "Enter a name for the category.";
const NOT_ABSOLUTE = "The folder must be an absolute path: start with / or ~/.";
const NOT_VALID = "is not valid: use letters, digits and - _ +, with single dots between them.";

describe("the limits are the daemon's", () => {
  test("as service/CategoryService has them", () => {
    expect([MAX_CATEGORIES, MAX_NAME_CHARS, MAX_FOLDER_BYTES, MAX_EXTENSIONS, MAX_EXTENSION_CHARS]).toEqual([64, 40, 512, 64, 24]);
  });
});

describe("strip", () => {
  test("takes the ordinary white space off both ends and leaves the inside as it is", () => {
    expect(strip("  a  b \t\n")).toBe("a  b");
  });

  test("takes what Java's strip() takes: the controls U+001C to U+001F, the vertical tab and the form feed", () => {
    expect(strip("\u001cx\u001f")).toBe("x");
    expect(strip("\u001dx\u001e")).toBe("x");
    expect(strip("\u000b\fx\r")).toBe("x");
  });

  test("takes the line and paragraph separators and the other spaces, wide and thin", () => {
    expect(strip("\u2028x\u2029")).toBe("x");
    expect(strip("\u3000\u2003x\u2009\u1680")).toBe("x");
  });

  test("leaves what Java leaves: the no-break spaces and the byte order mark", () => {
    expect(strip("\u00a0x\u00a0")).toBe("\u00a0x\u00a0");
    expect(strip("\u2007x\u202f")).toBe("\u2007x\u202f");
    expect(strip("\ufeffx")).toBe("\ufeffx");
  });

  test("is not stopped by a character outside the first plane, and does not split it", () => {
    expect(strip(" \u{1F600} ")).toBe("\u{1F600}");
    expect(strip("\u{1F600}")).toBe("\u{1F600}");
  });

  test("leaves nothing of white space alone, and of an empty text", () => {
    expect(strip(" \t \u2003")).toBe("");
    expect(strip("")).toBe("");
  });
});

describe("a form that is fine", () => {
  test("is accepted with a name only", () => {
    expect(validateCategory(blank)).toBeNull();
  });

  test("is accepted with all three", () => {
    accepted({ name: "Fonts", folder: "~/Fonts", extensions: ".ttf .otf" });
  });
});

describe("the name", () => {
  test("is required: nothing, spaces and tabs are all nothing", () => {
    for (const name of ["", "   ", "\t\n", "\u3000"]) {
      expect(refused({ name })).toEqual({ field: "name", message: NAME_REQUIRED });
    }
  });

  test("has no control character, inside or at the ends", () => {
    for (const name of ["a\u0000b", "a\u0007", "\u0001a", "a\u007fb", "a\u0085b", "a\u009fb", "a\nb", "a\tb"]) {
      expect(refused({ name })).toEqual({ field: "name", message: NAME_CHARS });
    }
  });

  test("has no space but the ordinary one: not a no-break space, an em space or the ideographic space", () => {
    for (const name of ["a\u00a0b", "a\u2003b", "a\u3000b", "a\u2007b", "a\u202fb", "\u00a0a", "a\u00a0"]) {
      expect(refused({ name })).toEqual({ field: "name", message: NAME_CHARS });
    }
  });

  test("has no line or paragraph separator", () => {
    expect(refused({ name: "a\u2028b" })).toEqual({ field: "name", message: NAME_CHARS });
    expect(refused({ name: "a\u2029b" })).toEqual({ field: "name", message: NAME_CHARS });
  });

  test("has no invisible character: not a zero-width space, a byte order mark, a soft hyphen or a direction override", () => {
    for (const name of ["a\u200bb", "a\ufeffb", "a\u00adb", "a\u202eb", "a\u2060b"]) {
      expect(refused({ name })).toEqual({ field: "name", message: NAME_CHARS });
    }
  });

  test("has no private-use character and no lone surrogate", () => {
    for (const name of ["a\ue000b", "a\ud800b", "a\udc00", "\u{f0000}", "\u{10fffd}", "\udbff"]) {
      expect(refused({ name })).toEqual({ field: "name", message: NAME_CHARS });
    }
  });

  test("leaves a code point that has no meaning in the tables used here to the daemon, whose tables may know it", () => {
    accepted({ name: "a\u0378b" }); /* not assigned (yet) in any version of Unicode */
    accepted({ name: "\ufdd0" }); /* a noncharacter */
  });

  test("keeps the two joiners that some alphabets are written with", () => {
    accepted({ name: "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645" }); /* Persian: a zero-width non-joiner */
    accepted({ name: "\u{1F468}\u200d\u{1F469}\u200d\u{1F467}" }); /* an emoji family: zero-width joiners */
  });

  test("is stripped as Java strips it, so a control that Java takes off the ends is not held against it", () => {
    accepted({ name: "Video\u001f" });
    accepted({ name: "\u001cVideo" });
    accepted({ name: "\u3000Video\u2003" });
  });

  test("may be 40 characters, and not 41", () => {
    accepted({ name: "x".repeat(40) });
    expect(refused({ name: "x".repeat(41) })).toEqual({ field: "name", message: "The name is too long (at most 40 characters)." });
  });

  test("is counted in characters, not in the 16-bit units a character outside the first plane takes two of", () => {
    accepted({ name: "\u{1F600}".repeat(40) });
    expect(refused({ name: "\u{1F600}".repeat(41) })).toEqual({ field: "name", message: "The name is too long (at most 40 characters)." });
  });

  test("is counted after the letters and their accents are composed, as it is kept", () => {
    accepted({ name: "e\u0301".repeat(40) }); /* 80 code points as typed, 40 as kept */
    expect(refused({ name: "e\u0301".repeat(41) }).message).toBe("The name is too long (at most 40 characters).");
  });

  test("is counted after the spaces and the ends are taken off: a run of spaces is one, and the ends are nothing", () => {
    accepted({ name: `${"x".repeat(19)}${" ".repeat(5)}${"y".repeat(20)}` }); /* 19 + 1 + 20 */
    accepted({ name: `   ${"x".repeat(40)}   ` });
    expect(refused({ name: `${"x".repeat(20)}${" ".repeat(5)}${"y".repeat(20)}` }).message).toBe("The name is too long (at most 40 characters).");
  });

  test("is judged for what it holds before what it lacks or how long it is", () => {
    expect(refused({ name: `${"x".repeat(60)}\u0000` }).message).toBe(NAME_CHARS);
    expect(refused({ name: "\u00a0" }).message).toBe(NAME_CHARS);
  });
});

describe("the folder", () => {
  test("may be left empty, and so may a folder that is only white space", () => {
    accepted({ folder: "" });
    accepted({ folder: "   " });
  });

  test("may be the home folder, a folder in it, or a path from the root", () => {
    for (const folder of ["~", "~/", "~/Videos", "~/a b/c", "/", "/mnt/media/Videos", "/home/me/Download s"]) {
      if (folder === "/") continue;
      accepted({ folder });
    }
  });

  test("must be an absolute path", () => {
    for (const folder of ["Videos", "./Videos", "../x", "~user/x", "~x", "C:\\Videos", "file:///x"]) {
      expect(refused({ folder })).toEqual({ field: "folder", message: NOT_ABSOLUTE });
    }
  });

  test("is not the root of the disk, however many slashes it is written with", () => {
    for (const folder of ["/", "//", "///"]) {
      expect(refused({ folder })).toEqual({ field: "folder", message: "The folder cannot be the root of the disk." });
    }
  });

  test("may end in slashes, which are not kept", () => {
    accepted({ folder: "~/Videos/" });
    accepted({ folder: "/mnt/x///" });
    accepted({ folder: "~//" });
  });

  test("has no control character, and that is said before it is said that the path is not absolute", () => {
    expect(refused({ folder: "~/a\u0007b" })).toEqual({ field: "folder", message: "The folder cannot contain control characters." });
    expect(refused({ folder: "a\u0007b" }).message).toBe("The folder cannot contain control characters.");
    expect(refused({ folder: "~/a\u007fb" }).message).toBe("The folder cannot contain control characters.");
  });

  test("is stripped as Java strips it", () => {
    accepted({ folder: "  ~/Videos  " });
    accepted({ folder: "\u001f~/Videos" });
    expect(refused({ folder: "\u00a0~/Videos" }).message).toBe(NOT_ABSOLUTE); /* a no-break space is not white space to Java */
  });

  test("may be 512 bytes and not 513, counted in UTF-8", () => {
    accepted({ folder: `/${"a".repeat(511)}` });
    expect(refused({ folder: `/${"a".repeat(512)}` })).toEqual({ field: "folder", message: "The folder is too long (at most 512 bytes)." });
    accepted({ folder: `/${"\u00e9".repeat(255)}` }); /* 1 + 510 */
    expect(refused({ folder: `/${"\u00e9".repeat(256)}` }).message).toBe("The folder is too long (at most 512 bytes).");
    accepted({ folder: `/${"\u20ac".repeat(170)}` }); /* 1 + 510 */
    expect(refused({ folder: `/${"\u20ac".repeat(171)}` }).message).toBe("The folder is too long (at most 512 bytes).");
  });

  test("is measured without the slashes that are not kept", () => {
    accepted({ folder: `/${"a".repeat(511)}///` });
  });
});

describe("the extensions", () => {
  test("may be none, and white space is none", () => {
    accepted({ extensions: "" });
    accepted({ extensions: "  \n , ,  " });
  });

  test("may be given with the dot, without it, or as a pattern, in any case, one or several", () => {
    for (const extensions of [".mp4", "mp4", "*.mp4", ".MP4", "Mp4", ".tar.gz", ".7z", ".a-b_c+d", ".x1", "*.tar.gz"]) {
      accepted({ extensions });
    }
  });

  test("are told apart by white space and commas, and all of them are looked at", () => {
    accepted({ extensions: ".mp4 .mkv,.avi, .mov\n.wmv\t.flv" });
    accepted({ extensions: " .mp4 ,, .mkv " });
    expect(refused({ extensions: ".mp4 .mkv, a$b" }).message).toBe(`The extension \u201ca$b\u201d ${NOT_VALID}`);
  });

  test("may be written in any alphabet, with combining marks, and with the accents typed either way", () => {
    for (const extensions of [".\u00e9", ".e\u0301", ".\u65e5\u672c", ".\u0434\u0430", ".\u0663", ".a\u0301", ".\u0301"]) {
      accepted({ extensions });
    }
  });

  test("have letters, digits and - _ + and single dots between them, and nothing else", () => {
    for (const extensions of [".", "..", ".a..b", ".a.", "*", ".*", "a/b", "a$", "mp4!", ".a;b", ".a@b", ".a\u00b2", ".mp4\u{1F600}", "a=b", "\u00e9\u2122", "*.", "*..", "..mp4", "...a", ".a.b..c"]) {
      expect(refused({ extensions })).toEqual({ field: "extensions", message: `The extension \u201c${extensions}\u201d ${NOT_VALID}` });
    }
  });

  test("may hold a code point that has no meaning in the tables used here: the daemon's tables may know it", () => {
    accepted({ extensions: ".a\u0378" });
    accepted({ extensions: "\u0378" });
  });

  test("say what was typed without what Java takes off its ends", () => {
    expect(refused({ extensions: "\u001fa$\u001f" }).message).toBe(`The extension \u201ca$\u201d ${NOT_VALID}`);
  });

  test("say what was typed, not what it would have become", () => {
    expect(refused({ extensions: "*.MP4$" }).message).toBe(`The extension \u201c*.MP4$\u201d ${NOT_VALID}`);
  });

  test("say it with no control character in it, and with a long one cut short", () => {
    expect(refused({ extensions: "a\u0001b" }).message).toBe(`The extension \u201ca?b\u201d ${NOT_VALID}`);
    expect(refused({ extensions: "a\u001fb" }).message).toBe(`The extension \u201ca?b\u201d ${NOT_VALID}`); /* the last of the C0 controls, which Java strips from the ends */
    expect(refused({ extensions: "a\u0085b" }).message).toBe(`The extension \u201ca?b\u201d ${NOT_VALID}`);
    expect(refused({ extensions: "a\u007fb" }).message).toBe(`The extension \u201ca?b\u201d ${NOT_VALID}`);
    expect(refused({ extensions: "a\u009fb" }).message).toBe(`The extension \u201ca?b\u201d ${NOT_VALID}`);
    expect(refused({ extensions: `${"a".repeat(30)}$` }).message).toBe(`The extension \u201c${"a".repeat(30)}\u2026\u201d ${NOT_VALID}`);
    expect(refused({ extensions: `${"a".repeat(29)}$` }).message).toBe(`The extension \u201c${"a".repeat(29)}$\u201d ${NOT_VALID}`);
  });

  test("may be 24 characters with the dot and not 25", () => {
    accepted({ extensions: `.${"a".repeat(23)}` });
    expect(refused({ extensions: `.${"a".repeat(24)}` })).toEqual({
      field: "extensions",
      message: `The extension \u201c.${"a".repeat(24)}\u201d is too long (at most 24 characters).`,
    });
  });

  test("are counted in characters, not in 16-bit units, and with the dot added to one that was typed without", () => {
    accepted({ extensions: "\u{1D49C}".repeat(23) }); /* a letter outside the first plane: .+23 = 24 characters */
    expect(refused({ extensions: "\u{1D49C}".repeat(24) }).message).toContain("is too long (at most 24 characters)");
    accepted({ extensions: "a".repeat(23) });
    expect(refused({ extensions: "a".repeat(24) }).message).toContain("is too long");
    accepted({ extensions: `*.${"a".repeat(23)}` });
    accepted({ extensions: "e\u0301".repeat(23) }); /* 46 code points as typed, 23 as kept */
    expect(refused({ extensions: "e\u0301".repeat(24) }).message).toContain("is too long (at most 24 characters)");
  });

  test("are told they are not valid before they are told they are too long", () => {
    expect(refused({ extensions: `.${"a".repeat(30)}$` }).message).toContain(NOT_VALID);
  });

  test("a part of nothing but what Java strips is passed over, as the daemon passes over it", () => {
    accepted({ extensions: ".mp4 \u001f .mkv" });
  });

  test("may be 64 and not 65, and the same one written in different ways is counted once", () => {
    const many = (n) => Array.from({ length: n }, (_, i) => `.e${i}`).join(" ");
    accepted({ extensions: many(64) });
    expect(refused({ extensions: many(65) })).toEqual({ field: "extensions", message: "A category can have at most 64 extensions." });
    accepted({ extensions: `${many(64)} .e0 e1 *.E2 .E3` });
    accepted({ extensions: `${many(63)} .mp4 mp4 *.mp4 .MP4` });
  });

  test("are counted after the ones that are wrong are looked for: a wrong one is said before there are too many", () => {
    const many = Array.from({ length: 70 }, (_, i) => `.e${i}`).join(" ");
    expect(refused({ extensions: `${many} a$` }).message).toContain(NOT_VALID);
  });
});

describe("what is wrong is said for the first of the fields that has something wrong, in the daemon's order", () => {
  test("the name before the folder and the extensions", () => {
    expect(refused({ name: "", folder: "x", extensions: "a$" }).field).toBe("name");
  });

  test("the folder before the extensions", () => {
    expect(refused({ folder: "x", extensions: "a$" }).field).toBe("folder");
  });

  test("the extensions last", () => {
    expect(refused({ extensions: "a$" }).field).toBe("extensions");
  });
});

describe("splitExtensions", () => {
  test("splits at white space and commas, in any number, and leaves nothing empty", () => {
    expect(splitExtensions(" .mp4, .mkv\n\n.avi\t,.mov ")).toEqual([".mp4", ".mkv", ".avi", ".mov"]);
    expect(splitExtensions("")).toEqual([]);
    expect(splitExtensions(" , ")).toEqual([]);
  });

  test("leaves what it splits as it was typed", () => {
    expect(splitExtensions("MP4 *.Mkv")).toEqual(["MP4", "*.Mkv"]);
  });

  test("does not split at a semicolon or a slash: those are not separators, and are not allowed in one", () => {
    expect(splitExtensions("a;b c/d")).toEqual(["a;b", "c/d"]);
  });
});

describe("categoryToDaemon", () => {
  test("is the body of a request: the name, the folder as savePath, and the extensions as a list", () => {
    expect(categoryToDaemon({ name: "Fonts", folder: "~/Fonts", extensions: ".ttf, .otf" })).toEqual({
      name: "Fonts",
      savePath: "~/Fonts",
      extensions: [".ttf", ".otf"],
    });
  });

  test("sends what was typed and leaves the cleaning to the daemon", () => {
    expect(categoryToDaemon({ name: "  Fonts  ", folder: " ~/Fonts/ ", extensions: "TTF *.OTF" })).toEqual({
      name: "  Fonts  ",
      savePath: " ~/Fonts/ ",
      extensions: ["TTF", "*.OTF"],
    });
  });

  test("sends a folder with nothing in it as none, and no extensions as an empty list", () => {
    expect(categoryToDaemon({ name: "General", folder: "", extensions: "" })).toEqual({ name: "General", savePath: null, extensions: [] });
    expect(categoryToDaemon({ name: "General", folder: "  \t", extensions: " " }).savePath).toBeNull();
  });
});

describe("draftFromCategory", () => {
  test("is what would have to be typed to make the category", () => {
    expect(draftFromCategory({ id: 3, name: "Fonts", folder: "~/Fonts", extensions: [".ttf", ".otf"] })).toEqual({
      name: "Fonts",
      folder: "~/Fonts",
      extensions: ".ttf .otf",
    });
  });

  test("has an empty folder for a category with none, and no extensions for one with none", () => {
    expect(draftFromCategory({ id: 6, name: "General", folder: null, extensions: [] })).toEqual({ name: "General", folder: "", extensions: "" });
  });

  test("is accepted by the checks, and turned back into what the category was", () => {
    const category = { id: 1, name: "Compressed", folder: null, extensions: [".zip", ".tar.gz", ".7z"] };
    const draft = draftFromCategory(category);
    expect(validateCategory(draft)).toBeNull();
    expect(categoryToDaemon(draft).extensions).toEqual(category.extensions);
  });
});

describe("takesOver", () => {
  const video = { id: 1, name: "Video", folder: null, extensions: [".mp4"] };
  const audio = { id: 2, name: "Audio", folder: null, extensions: [".mp3"] };
  const general = { id: 3, name: "General", folder: null, extensions: [] };

  test("is the category with no extensions, whichever is deleted", () => {
    expect(takesOver([video, audio, general], 1)).toBe(general);
    expect(takesOver([video, audio, general], 2)).toBe(general);
  });

  test("is none when no other category has none", () => {
    expect(takesOver([video, audio], 1)).toBeNull();
  });

  test("is none when the category that is deleted is the one with none", () => {
    expect(takesOver([video, audio, general], 3)).toBeNull();
  });

  test("is the first of them if there are more (the daemon allows one, a hand-written database might not)", () => {
    const other = { id: 4, name: "Other", folder: null, extensions: [] };
    expect(takesOver([video, other, general], 1)).toBe(other);
  });

  test("is none for a list with nothing in it", () => {
    expect(takesOver([], 1)).toBeNull();
  });
});
