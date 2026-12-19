import reducer, {
  categoriesFailed, categoriesLoaded, categoryChosen, categoryRemoved, categorySaved, initialCategories, readStarted, selectCategories,
  selectCategoriesError, selectChosenCategory, selectChosenId,
} from "./categoriesSlice";
import { categoryFromDaemon } from "../model/categories";
import { daemonCategories } from "../testing/fixtures";

const list = () => daemonCategories().map(categoryFromDaemon);
const wrap = (categories) => ({ categories });
const initial = () => reducer(undefined, { type: "@@init" });

/* A list that was asked for and has arrived. */
const loaded = (items = list(), state = initial()) => {
  const started = reducer(state, readStarted());
  return reducer(started, categoriesLoaded({ items, version: started.version }));
};

describe("categories slice", () => {
  test("starts with nothing known, nothing chosen and nothing wrong", () => {
    expect(initial()).toEqual(initialCategories);
    expect(selectCategories(wrap(initial()))).toBeNull();
  });

  test("a list that arrives is kept, and clears what was wrong with the last read", () => {
    let state = reducer(initial(), readStarted());
    state = reducer(state, categoriesFailed({ message: "no answer", version: state.version }));
    expect(selectCategoriesError(wrap(state))).toBe("no answer");

    state = reducer(state, readStarted());
    state = reducer(state, categoriesLoaded({ items: list(), version: state.version }));
    expect(selectCategories(wrap(state)).map((c) => c.name)).toEqual(["Video", "Audio", "Documents", "Compressed", "Software", "General"]);
    expect(selectCategoriesError(wrap(state))).toBe("");
  });

  test("a read that failed keeps what was known, and says why", () => {
    let state = loaded();
    state = reducer(state, readStarted());
    state = reducer(state, categoriesFailed({ message: "Cannot reach the daemon.", version: state.version }));
    expect(selectCategories(wrap(state))).toHaveLength(6);
    expect(selectCategoriesError(wrap(state))).toBe("Cannot reach the daemon.");
  });

  test("an answer that comes after another read has started is dropped: it cannot put back what a newer one replaced", () => {
    let state = reducer(initial(), readStarted());
    const first = state.version;
    state = reducer(state, readStarted());
    const second = state.version;

    state = reducer(state, categoriesLoaded({ items: list().slice(0, 1), version: second }));
    expect(selectCategories(wrap(state))).toHaveLength(1);
    state = reducer(state, categoriesLoaded({ items: list(), version: first }));
    expect(selectCategories(wrap(state))).toHaveLength(1);
    state = reducer(state, categoriesFailed({ message: "late", version: first }));
    expect(selectCategoriesError(wrap(state))).toBe("");
  });

  test("a failure of the newest read is kept, and one of an older read is not", () => {
    let state = reducer(initial(), readStarted());
    const first = state.version;
    state = reducer(state, readStarted());
    state = reducer(state, categoriesFailed({ message: "older", version: first }));
    expect(selectCategoriesError(wrap(state))).toBe("");
    state = reducer(state, categoriesFailed({ message: "newest", version: state.version }));
    expect(selectCategoriesError(wrap(state))).toBe("newest");
  });

  describe("the category the download list is narrowed to", () => {
    test("is chosen by its id, and let go of with null", () => {
      let state = reducer(loaded(), categoryChosen(4));
      expect(selectChosenId(wrap(state))).toBe(4);
      expect(selectChosenCategory(wrap(state))).toMatchObject({ id: 4, name: "Compressed" });
      state = reducer(state, categoryChosen(null));
      expect(selectChosenId(wrap(state))).toBeNull();
      expect(selectChosenCategory(wrap(state))).toBeNull();
    });

    test("cannot be a category that is not there, or any before the list is known", () => {
      expect(selectChosenId(wrap(reducer(loaded(), categoryChosen(99))))).toBeNull();
      expect(selectChosenId(wrap(reducer(initial(), categoryChosen(1))))).toBeNull();
    });

    test("asking for one that is not there lets go of the one that was chosen", () => {
      const state = reducer(reducer(loaded(), categoryChosen(2)), categoryChosen(99));
      expect(selectChosenId(wrap(state))).toBeNull();
    });

    test("stays when the new list still has it, even if the category changed", () => {
      let state = reducer(loaded(), categoryChosen(2));
      const changed = list().map((c) => (c.id === 2 ? { ...c, name: "Music", extensions: [".mp3"] } : c));
      state = loaded(changed, state);
      expect(selectChosenCategory(wrap(state))).toMatchObject({ id: 2, name: "Music" });
    });

    test("is dropped when a new list does not have it, so the downloads cannot stay narrowed to a category that is gone", () => {
      let state = reducer(loaded(), categoryChosen(2));
      state = loaded(list().filter((c) => c.id !== 2), state);
      expect(selectChosenId(wrap(state))).toBeNull();
      expect(selectCategories(wrap(state))).toHaveLength(5);
    });

    test("is kept when a read fails: nothing is known to be gone", () => {
      let state = reducer(loaded(), categoryChosen(2));
      state = reducer(state, readStarted());
      state = reducer(state, categoriesFailed({ message: "no answer", version: state.version }));
      expect(selectChosenId(wrap(state))).toBe(2);
    });
  });

  test("the chosen category is the same object while nothing changes, so what is drawn from it is not drawn again", () => {
    const state = wrap(reducer(loaded(), categoryChosen(3)));
    expect(selectChosenCategory(state)).toBe(selectChosenCategory(state));
  });
});

describe("categories slice: what the daemon did here", () => {
  const fonts = { id: 7, name: "Fonts", folder: null, extensions: [".ttf"] };
  const names = (state) => selectCategories(wrap(state)).map((c) => c.name);

  describe("categorySaved", () => {
    test("adds a category that is new, after the others", () => {
      const state = reducer(loaded(), categorySaved(fonts));
      expect(names(state)).toEqual(["Video", "Audio", "Documents", "Compressed", "Software", "General", "Fonts"]);
      expect(selectCategories(wrap(state))[6]).toEqual(fonts);
    });

    test("replaces a category that was there, where it was", () => {
      const renamed = { ...list()[1], name: "Music", extensions: [".mp3"] };
      const state = reducer(loaded(), categorySaved(renamed));
      expect(names(state)).toEqual(["Video", "Music", "Documents", "Compressed", "Software", "General"]);
      expect(selectCategories(wrap(state))[1].extensions).toEqual([".mp3"]);
    });

    test("keeps the list in the order of the ids, which is the order the daemon lists them in", () => {
      const state = reducer(loaded(list().filter((c) => c.id !== 3)), categorySaved({ ...list()[2] }));
      expect(selectCategories(wrap(state)).map((c) => c.id)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(selectCategories(wrap(reducer(loaded(), categorySaved({ ...fonts, id: 0 })))).map((c) => c.id)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    });

    test("leaves the other categories as they were, the same objects", () => {
      const before = loaded();
      const after = reducer(before, categorySaved(fonts));
      selectCategories(wrap(before)).forEach((c, i) => expect(selectCategories(wrap(after))[i]).toBe(c));
    });

    test("does not make a list of one category when the others are not known", () => {
      const state = reducer(initial(), categorySaved(fonts));
      expect(selectCategories(wrap(state))).toBeNull();
    });

    test("is not a read: it does not touch what was wrong with the last one, or the choice", () => {
      let state = loaded();
      state = reducer(state, categoryChosen(2));
      state = reducer(state, readStarted());
      state = reducer(state, categoriesFailed({ message: "late", version: state.version }));
      state = reducer(state, categorySaved(fonts));
      expect(selectCategoriesError(wrap(state))).toBe("late");
      expect(selectChosenId(wrap(state))).toBe(2);
    });

    test("makes a read that was started before it out of date: its answer is dropped, so it cannot take the change away", () => {
      let state = loaded();
      state = reducer(state, readStarted());
      const read = state.version;
      state = reducer(state, categorySaved(fonts));
      state = reducer(state, categoriesLoaded({ items: list(), version: read }));
      expect(names(state)).toContain("Fonts");
      state = reducer(state, categoriesFailed({ message: "late", version: read }));
      expect(selectCategoriesError(wrap(state))).toBe("");
    });

    test("does not make out of date a read that is started after it", () => {
      let state = reducer(loaded(), categorySaved(fonts));
      state = reducer(state, readStarted());
      state = reducer(state, categoriesLoaded({ items: list(), version: state.version }));
      expect(names(state)).not.toContain("Fonts");
    });
  });

  describe("categoryRemoved", () => {
    test("takes a category out, and leaves the others where they are", () => {
      const state = reducer(loaded(), categoryRemoved(2));
      expect(names(state)).toEqual(["Video", "Documents", "Compressed", "Software", "General"]);
    });

    test("leaves the list as it was for an id that is not there", () => {
      const state = reducer(loaded(), categoryRemoved(99));
      expect(names(state)).toHaveLength(6);
    });

    test("lets go of the choice when it was the one that was deleted, and keeps it when it was another", () => {
      const chosen = reducer(loaded(), categoryChosen(2));
      expect(selectChosenId(wrap(reducer(chosen, categoryRemoved(2))))).toBeNull();
      expect(selectChosenId(wrap(reducer(chosen, categoryRemoved(3))))).toBe(2);
    });

    test("with the list not known, there is nothing to take it out of", () => {
      expect(selectCategories(wrap(reducer(initial(), categoryRemoved(2))))).toBeNull();
    });

    test("makes a read that was started before it out of date, as a save does", () => {
      let state = loaded();
      state = reducer(state, readStarted());
      const read = state.version;
      state = reducer(state, categoryRemoved(2));
      state = reducer(state, categoriesLoaded({ items: list(), version: read }));
      expect(names(state)).not.toContain("Audio");
    });
  });
});
