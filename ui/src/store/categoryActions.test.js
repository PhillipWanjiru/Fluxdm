import { makeStore } from "./index";
import { selectCategories, selectCategoriesError, selectChosenId, categoryChosen } from "./categoriesSlice";
import { loadCategories } from "./categoryActions";
import { getCategories } from "../api/categories";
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
  getCategories.mockReset();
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
