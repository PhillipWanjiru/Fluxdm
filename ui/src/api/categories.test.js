import { AxiosError } from "axios";
import { client } from "./client";
import { createCategory, deleteCategory, getCategories, updateCategory } from "./categories";
import { installFakeDaemon } from "../testing/fakeDaemon";
import { daemonCategories, daemonCategory } from "../testing/fixtures";

describe("api/categories", () => {
  test("getCategories reads the list as models, in the order the daemon sent it", async () => {
    const daemon = installFakeDaemon(client, { "GET /categories": () => ({ data: daemonCategories() }) });
    const list = await getCategories();
    expect(list.map((c) => c.name)).toEqual(["Video", "Audio", "Documents", "Compressed", "Software", "General"]);
    expect(list[0]).toEqual({ id: 1, name: "Video", folder: "~/Videos", extensions: [".mp4", ".mkv", ".webm"] });
    expect(list[5]).toEqual({ id: 6, name: "General", folder: null, extensions: [] });
    expect(daemon.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /categories"]);
  });

  test("leaves out entries that are not categories: no id, an id that is not a whole number, or no name", async () => {
    installFakeDaemon(client, {
      "GET /categories": () => ({
        data: [daemonCategory({ id: 3, name: "Kept" }), { name: "no id" }, null, "text", daemonCategory({ id: "4" }), daemonCategory({ id: 1.5 }), daemonCategory({ id: 5, name: null })],
      }),
    });
    expect((await getCategories()).map((c) => c.id)).toEqual([3]);
  });

  test("refuses an answer that is not a list", async () => {
    installFakeDaemon(client, { "GET /categories": () => ({ data: { error: "not a list" } }) });
    await expect(getCategories()).rejects.toMatchObject({ name: "ApiError", kind: "protocol" });
  });

  test("shows the daemon's own words when it refuses", async () => {
    installFakeDaemon(client, { "GET /categories": () => ({ status: 503, data: { error: "the database is busy" } }) });
    await expect(getCategories()).rejects.toMatchObject({ kind: "unavailable", status: 503, message: "the database is busy" });
  });

  describe("createCategory", () => {
    test("posts what was typed, in the shape of the daemon's CategoryDraft, and answers with the category as the daemon keeps it", async () => {
      const daemon = installFakeDaemon(client, {
        "POST /categories": ({ body }) => ({ data: daemonCategory({ id: 7, name: body.name.trim(), savePath: "~/Fonts", extensions: [".ttf", ".otf"] }) }),
      });
      const made = await createCategory({ name: " Fonts ", folder: "~/Fonts/", extensions: "TTF, *.otf" });
      expect(made).toEqual({ id: 7, name: "Fonts", folder: "~/Fonts", extensions: [".ttf", ".otf"] });
      expect(daemon.calls).toHaveLength(1);
      expect(daemon.calls[0]).toMatchObject({ method: "POST", path: "/categories", body: { name: " Fonts ", savePath: "~/Fonts/", extensions: ["TTF", "*.otf"] } });
      expect(Object.keys(daemon.calls[0].body).sort()).toEqual(["extensions", "name", "savePath"]);
    });

    test("sends no folder as null and no extensions as an empty list", async () => {
      const daemon = installFakeDaemon(client, { "POST /categories": () => ({ data: daemonCategory({ id: 8, name: "Rest", savePath: null, extensions: [] }) }) });
      const made = await createCategory({ name: "Rest", folder: "", extensions: "" });
      expect(daemon.calls[0].body).toEqual({ name: "Rest", savePath: null, extensions: [] });
      expect(made).toEqual({ id: 8, name: "Rest", folder: null, extensions: [] });
    });

    test("shows the daemon's own words when it refuses, with the kind of refusal", async () => {
      installFakeDaemon(client, { "POST /categories": () => ({ status: 409, data: { error: 'there is already a category named "Video"' } }) });
      await expect(createCategory({ name: "video", folder: "", extensions: "" })).rejects.toMatchObject({
        name: "ApiError", kind: "conflict", status: 409, message: 'there is already a category named "Video"',
      });
    });

    test("refuses an answer that is not a category", async () => {
      for (const data of [undefined, null, "text", {}, { name: "no id" }, { id: "1", name: "id as text" }, { id: 1.5, name: "x" }, { id: 1 }, []]) {
        installFakeDaemon(client, { "POST /categories": () => ({ data }) });
        await expect(createCategory({ name: "X", folder: "", extensions: "" })).rejects.toMatchObject({
          kind: "protocol",
          message: "The daemon sent something other than a category.",
        });
      }
    });
  });

  describe("updateCategory", () => {
    test("puts what was typed at the category's own address, and answers with the category as the daemon keeps it", async () => {
      const daemon = installFakeDaemon(client, { "PUT /categories/:id": ({ params }) => ({ data: daemonCategory({ id: Number(params.id), name: "Music", savePath: "~/Music", extensions: [".mp3"] }) }) });
      const changed = await updateCategory(2, { name: "Music", folder: "~/Music", extensions: "mp3" });
      expect(changed).toEqual({ id: 2, name: "Music", folder: "~/Music", extensions: [".mp3"] });
      expect(daemon.calls).toHaveLength(1);
      expect(daemon.calls[0]).toMatchObject({ method: "PUT", path: "/categories/2", body: { name: "Music", savePath: "~/Music", extensions: ["mp3"] } });
    });

    test("shows the daemon's own words when it does not have the category", async () => {
      installFakeDaemon(client, { "PUT /categories/:id": () => ({ status: 404, data: { error: "no category with id 9" } }) });
      await expect(updateCategory(9, { name: "X", folder: "", extensions: "" })).rejects.toMatchObject({ kind: "not_found", status: 404, message: "no category with id 9" });
    });

    test("refuses an answer that is not a category", async () => {
      installFakeDaemon(client, { "PUT /categories/:id": () => ({ data: { ok: true } }) });
      await expect(updateCategory(2, { name: "X", folder: "", extensions: "" })).rejects.toMatchObject({
        kind: "protocol",
        message: "The daemon sent something other than a category.",
      });
    });
  });

  describe("deleteCategory", () => {
    test("deletes at the category's own address, and answers with nothing", async () => {
      const daemon = installFakeDaemon(client, { "DELETE /categories/:id": () => ({ data: "" }) });
      await expect(deleteCategory(4)).resolves.toBeUndefined();
      expect(daemon.calls).toHaveLength(1);
      expect(daemon.calls[0]).toMatchObject({ method: "DELETE", path: "/categories/4", body: null });
    });

    test("shows the daemon's own words when it refuses", async () => {
      installFakeDaemon(client, { "DELETE /categories/:id": () => ({ status: 409, data: { error: "there has to be at least one category" } }) });
      await expect(deleteCategory(1)).rejects.toMatchObject({ kind: "conflict", message: "there has to be at least one category" });
    });

    test("tells a category that is not there from a refusal", async () => {
      installFakeDaemon(client, { "DELETE /categories/:id": () => ({ status: 404, data: { error: "no category with id 4" } }) });
      await expect(deleteCategory(4)).rejects.toMatchObject({ kind: "not_found" });
    });

    test("tells a daemon that cannot be reached", async () => {
      installFakeDaemon(client, { "DELETE /categories/:id": ({ config }) => { throw new AxiosError("Network Error", "ERR_NETWORK", config); } });
      await expect(deleteCategory(4)).rejects.toMatchObject({ kind: "unreachable" });
    });
  });
});
