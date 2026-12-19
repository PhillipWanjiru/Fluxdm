import { makeStore } from "./index";
import { selectCategories, selectCategoriesError, selectChosenId, categoryChosen } from "./categoriesSlice";
import { addCategory, changeCategory, loadCategories, removeCategory } from "./categoryActions";
import { createCategory, deleteCategory, getCategories, updateCategory } from "../api/categories";
import { ApiError } from "../api/errors";
import { categoryFromDaemon } from "../model/categories";
import { daemonCategories } from "../testing/fixtures";

jest.mock("../api/categories");

const list = () => daemonCategories().map(categoryFromDaemon);
const names = (store) => (selectCategories(store.getState()) || []).map((c) => c.name);

/* A call that is answered when the test says so. */
const pending = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

beforeEach(() => {
  [getCategories, createCategory, updateCategory, deleteCategory].forEach((mock) => mock.mockReset());
});

describe("loadCategories", () => {
  test("puts what the daemon says in the store, and resolves to true", async () => {
    getCategories.mockResolvedValue(list());
    const store = makeStore();
    await expect(store.dispatch(loadCategories())).resolves.toBe(true);
    expect(names(store)).toEqual(["Video", "Audio", "Documents", "Compressed", "Software", "General"]);
    expect(selectCategoriesError(store.getState())).toBe("");
  });

  test("a failure is not thrown: what the store had stays, and the reason is kept", async () => {
    const store = makeStore();
    getCategories.mockResolvedValueOnce(list());
    await store.dispatch(loadCategories());
    getCategories.mockRejectedValueOnce(new ApiError("Cannot reach the daemon.", { kind: "unreachable" }));

    await expect(store.dispatch(loadCategories())).resolves.toBe(false);
    expect(names(store)).toHaveLength(6);
    expect(selectCategoriesError(store.getState())).toBe("Cannot reach the daemon.");
  });

  test("an error that says nothing is still reported", async () => {
    getCategories.mockRejectedValue(undefined);
    const store = makeStore();
    await expect(store.dispatch(loadCategories())).resolves.toBe(false);
    expect(selectCategoriesError(store.getState())).toBe("unknown error");
  });

  test("the next read that works clears the reason", async () => {
    const store = makeStore();
    getCategories.mockRejectedValueOnce(new ApiError("The daemon is not ready.", { kind: "unavailable" }));
    await store.dispatch(loadCategories());
    expect(selectCategoriesError(store.getState())).not.toBe("");

    getCategories.mockResolvedValueOnce(list());
    await store.dispatch(loadCategories());
    expect(selectCategoriesError(store.getState())).toBe("");
  });

  test("when two reads are on their way, the one asked for last is the one that counts, whichever answers last", async () => {
    const store = makeStore();
    const older = pending();
    const newer = pending();
    getCategories.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);

    const first = store.dispatch(loadCategories());
    const second = store.dispatch(loadCategories());
    newer.resolve(list().slice(0, 2));
    await second;
    expect(names(store)).toEqual(["Video", "Audio"]);

    older.resolve(list());
    await expect(first).resolves.toBe(true); /* it was answered; the answer is not used */
    expect(names(store)).toEqual(["Video", "Audio"]);
  });

  test("a failure of an older read does not disturb the newer one's list", async () => {
    const store = makeStore();
    const older = pending();
    getCategories.mockReturnValueOnce(older.promise).mockResolvedValueOnce(list());

    const first = store.dispatch(loadCategories());
    await store.dispatch(loadCategories());
    older.reject(new ApiError("late failure", { kind: "timeout" }));
    await expect(first).resolves.toBe(false);
    expect(names(store)).toHaveLength(6);
    expect(selectCategoriesError(store.getState())).toBe("");
  });

  test("a category that is chosen and no longer there is dropped by the read", async () => {
    const store = makeStore();
    getCategories.mockResolvedValueOnce(list());
    await store.dispatch(loadCategories());
    store.dispatch(categoryChosen(2));
    expect(selectChosenId(store.getState())).toBe(2);

    getCategories.mockResolvedValueOnce(list().filter((c) => c.id !== 2));
    await store.dispatch(loadCategories());
    expect(selectChosenId(store.getState())).toBeNull();
  });
});

/* A store that has read the six categories. */
async function loadedStore() {
  const store = makeStore();
  getCategories.mockResolvedValueOnce(list());
  await store.dispatch(loadCategories());
  getCategories.mockClear();
  return store;
}

const draft = { name: "Fonts", folder: "", extensions: ".ttf" };
const fonts = { id: 7, name: "Fonts", folder: null, extensions: [".ttf"] };
const refusal = (kind, message) => new ApiError(message, { kind });

describe("addCategory", () => {
  test("asks the daemon with what was typed, puts the category it answers with in the list, and resolves to it", async () => {
    const store = await loadedStore();
    createCategory.mockResolvedValue(fonts);
    await expect(store.dispatch(addCategory(draft))).resolves.toEqual(fonts);
    expect(createCategory).toHaveBeenCalledWith(draft);
    expect(names(store)).toEqual(["Video", "Audio", "Documents", "Compressed", "Software", "General", "Fonts"]);
  });

  test("does not read the list again when it worked: it is what the daemon answered", async () => {
    const store = await loadedStore();
    createCategory.mockResolvedValue(fonts);
    await store.dispatch(addCategory(draft));
    expect(getCategories).not.toHaveBeenCalled();
  });

  test("a refusal is thrown as it came, the list is not changed by it, and the list is read again", async () => {
    const store = await loadedStore();
    const error = refusal("conflict", 'there is already a category named "Fonts"');
    createCategory.mockRejectedValue(error);
    getCategories.mockResolvedValue(list().slice(0, 3));

    await expect(store.dispatch(addCategory(draft))).rejects.toBe(error);
    expect(getCategories).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(names(store)).toEqual(["Video", "Audio", "Documents"]); /* what the daemon has, as it was read */
  });

  test("a refusal is thrown at once, without waiting for the list to be read", async () => {
    const store = await loadedStore();
    const error = refusal("bad_request", "name is required");
    createCategory.mockRejectedValue(error);
    getCategories.mockReturnValue(pending().promise); /* never answers */
    await expect(store.dispatch(addCategory(draft))).rejects.toBe(error);
  });

  test("a request that was never answered may have been done, so the list is read again then too", async () => {
    const store = await loadedStore();
    createCategory.mockRejectedValue(refusal("timeout", "The daemon did not answer in time."));
    getCategories.mockResolvedValue(list());
    await expect(store.dispatch(addCategory(draft))).rejects.toMatchObject({ kind: "timeout" });
    expect(getCategories).toHaveBeenCalledTimes(1);
  });

  test("a read that was on its way when the answer came is dropped: it cannot take the new category away", async () => {
    const store = await loadedStore();
    const read = pending();
    getCategories.mockReturnValueOnce(read.promise);
    const reading = store.dispatch(loadCategories());
    createCategory.mockResolvedValue(fonts);
    await store.dispatch(addCategory(draft));

    read.resolve(list());
    await reading;
    expect(names(store)).toContain("Fonts");
  });
});

describe("changeCategory", () => {
  const renamed = { id: 2, name: "Music", folder: "~/Music", extensions: [".mp3"] };

  test("asks the daemon for that category with what was typed, replaces it in the list where it was, and resolves to it", async () => {
    const store = await loadedStore();
    updateCategory.mockResolvedValue(renamed);
    await expect(store.dispatch(changeCategory(2, draft))).resolves.toEqual(renamed);
    expect(updateCategory).toHaveBeenCalledWith(2, draft);
    expect(names(store)).toEqual(["Video", "Music", "Documents", "Compressed", "Software", "General"]);
    expect(getCategories).not.toHaveBeenCalled();
  });

  test("a refusal is thrown as it came, and the list is read again", async () => {
    const store = await loadedStore();
    const error = refusal("not_found", "no category with id 2");
    updateCategory.mockRejectedValue(error);
    getCategories.mockResolvedValue(list().filter((c) => c.id !== 2));

    await expect(store.dispatch(changeCategory(2, draft))).rejects.toBe(error);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getCategories).toHaveBeenCalledTimes(1);
    expect(names(store)).not.toContain("Audio");
  });

  test("a refusal leaves the list as it was until it has been read again", async () => {
    const store = await loadedStore();
    updateCategory.mockRejectedValue(refusal("conflict", "the extension .mp3 is already in the category \"Audio\""));
    getCategories.mockReturnValue(pending().promise);
    await expect(store.dispatch(changeCategory(1, draft))).rejects.toMatchObject({ kind: "conflict" });
    expect(names(store)).toHaveLength(6);
    expect(selectCategories(store.getState())[0].name).toBe("Video");
  });
});

describe("removeCategory", () => {
  test("asks the daemon, and takes the category out of the list when it has done it", async () => {
    const store = await loadedStore();
    deleteCategory.mockResolvedValue(undefined);
    await expect(store.dispatch(removeCategory(2))).resolves.toBeUndefined();
    expect(deleteCategory).toHaveBeenCalledWith(2);
    expect(names(store)).toEqual(["Video", "Documents", "Compressed", "Software", "General"]);
    expect(getCategories).not.toHaveBeenCalled();
  });

  test("lets go of the choice when it was the category that went", async () => {
    const store = await loadedStore();
    store.dispatch(categoryChosen(2));
    deleteCategory.mockResolvedValue(undefined);
    await store.dispatch(removeCategory(2));
    expect(selectChosenId(store.getState())).toBeNull();
  });

  test("a category that the daemon does not have is gone, as asked: it is taken out, and that is not a failure", async () => {
    const store = await loadedStore();
    deleteCategory.mockRejectedValue(refusal("not_found", "no category with id 2"));
    await expect(store.dispatch(removeCategory(2))).resolves.toBeUndefined();
    expect(names(store)).not.toContain("Audio");
    expect(getCategories).not.toHaveBeenCalled(); /* nothing is in doubt */
  });

  test("a refusal is thrown as it came, nothing is taken out, and the list is read again", async () => {
    const store = await loadedStore();
    const error = refusal("conflict", "there has to be at least one category; make another before deleting this one");
    deleteCategory.mockRejectedValue(error);
    getCategories.mockReturnValue(pending().promise);

    await expect(store.dispatch(removeCategory(2))).rejects.toBe(error);
    expect(names(store)).toHaveLength(6);
    expect(getCategories).toHaveBeenCalledTimes(1);
  });

  test("a daemon that cannot be reached is thrown too, with an error that says nothing as well", async () => {
    const store = await loadedStore();
    deleteCategory.mockRejectedValueOnce(refusal("unreachable", "Cannot reach the FluxDM daemon."));
    getCategories.mockReturnValue(pending().promise);
    await expect(store.dispatch(removeCategory(2))).rejects.toMatchObject({ kind: "unreachable" });

    deleteCategory.mockRejectedValueOnce(undefined);
    await expect(store.dispatch(removeCategory(2))).rejects.toBeUndefined();
    expect(names(store)).toHaveLength(6);
  });
});
