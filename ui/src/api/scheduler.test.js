import { client } from "./client";
import { createTask, deleteTask, getTasks } from "./scheduler";
import { installFakeDaemon } from "../testing/fakeDaemon";

describe("api/scheduler", () => {
  test("getTasks reads the tasks, with the zone of the one that has it", async () => {
    installFakeDaemon(client, {
      "GET /scheduler": () => ({
        data: [
          { id: 1, downloadId: 7, triggerAt: 1790000000, repeatSecs: 86400, zone: "Africa/Nairobi", enabled: true },
          { id: 2, downloadId: null, triggerAt: 5, enabled: false },
        ],
      }),
    });
    expect(await getTasks()).toEqual([
      { id: 1, downloadId: 7, triggerAt: 1790000000, repeatSecs: 86400, zone: "Africa/Nairobi", enabled: true },
      { id: 2, downloadId: null, triggerAt: 5, repeatSecs: 0, zone: null, enabled: false },
    ]);
  });

  test("getTasks refuses what is not a list", async () => {
    installFakeDaemon(client, { "GET /scheduler": () => ({ data: { tasks: [] } }) });
    await expect(getTasks()).rejects.toMatchObject({ kind: "protocol" });
  });

  test("createTask posts exactly the three fields of a task that runs once", async () => {
    const daemon = installFakeDaemon(client, { "POST /scheduler": ({ body }) => ({ data: { ...body, id: 3, enabled: true } }) });
    const task = await createTask({ downloadId: 7, triggerAt: 1790000000, zone: "Africa/Nairobi", junk: true });
    expect(daemon.calls[0].body).toEqual({ downloadId: 7, triggerAt: 1790000000, repeatSecs: 0 });
    expect(task).toMatchObject({ id: 3, repeatSecs: 0, zone: null });
  });

  test("createTask posts the zone of a repeat of whole days, and the task made comes back with it", async () => {
    const daemon = installFakeDaemon(client, { "POST /scheduler": ({ body }) => ({ data: { ...body, id: 4, enabled: true } }) });
    const task = await createTask({ downloadId: 7, triggerAt: 1790000000, repeatSecs: 86400, zone: "America/New_York" });
    expect(daemon.calls[0].body).toEqual({ downloadId: 7, triggerAt: 1790000000, repeatSecs: 86400, zone: "America/New_York" });
    expect(task).toMatchObject({ id: 4, repeatSecs: 86400, zone: "America/New_York" });
  });

  test("createTask says why the daemon refused", async () => {
    installFakeDaemon(client, { "POST /scheduler": () => ({ status: 400, data: { error: "zone is not a time zone this daemon knows: Mars/Olympus_Mons" } }) });
    await expect(createTask({ downloadId: 7, triggerAt: 1790000000, repeatSecs: 86400, zone: "Mars/Olympus_Mons" })).rejects.toThrow(
      "zone is not a time zone this daemon knows: Mars/Olympus_Mons",
    );
  });

  test("deleteTask deletes it", async () => {
    const daemon = installFakeDaemon(client, { "DELETE /scheduler/:id": () => ({ status: 200 }) });
    await deleteTask(3);
    expect(daemon.calls[0]).toMatchObject({ method: "DELETE", path: "/scheduler/3" });
  });
});
