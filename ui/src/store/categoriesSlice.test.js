import reducer, {
  categoriesFailed, categoriesLoaded, categoryChosen, initialCategories, readStarted, selectCategories, selectCategoriesError,
  selectChosenCategory, selectChosenId,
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
