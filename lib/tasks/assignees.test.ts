import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UnauthorizedError } from "../auth/errors";
import { createDb, type DbHandle } from "../db/client";
import { projects, tasks } from "../db/schema";
import { NotFoundError } from "../errors";
import { listAssigneesByTaskId, setTaskAssignees } from "./assignees";

const SESSION = { userId: "u1" };

describe("tasks/assignees", () => {
  let dir: string;
  let handle: DbHandle;
  let projectId: string;
  let taskId: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "pj-pilot-assignees-test-"));
    handle = createDb(`file:${join(dir, "test.db")}`);
    await migrate(handle.db, { migrationsFolder: "./drizzle" });

    const [project] = await handle.db.insert(projects).values({ name: "P" }).returning();
    if (!project) {
      throw new Error("Failed to create test project");
    }
    projectId = project.id;
    const [task] = await handle.db
      .insert(tasks)
      .values({
        projectId: project.id,
        title: "T",
        startDate: "2026-08-01",
        endDate: "2026-08-05",
      })
      .returning();
    if (!task) {
      throw new Error("Failed to create test task");
    }
    taskId = task.id;
  });

  afterEach(() => {
    try {
      handle.client.close();
    } finally {
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  async function assigneesOf(id: string) {
    return (await listAssigneesByTaskId(handle.db, SESSION, projectId))[id] ?? [];
  }

  async function insertTask(overrides: Partial<typeof tasks.$inferInsert> = {}) {
    const [task] = await handle.db
      .insert(tasks)
      .values({
        projectId,
        title: "T",
        startDate: "2026-08-01",
        endDate: "2026-08-05",
        ...overrides,
      })
      .returning();
    if (!task) {
      throw new Error("Failed to create test task");
    }
    return task;
  }

  describe("listAssigneesByTaskId", () => {
    it("ログインしていなければ UnauthorizedError を投げる", async () => {
      await expect(listAssigneesByTaskId(handle.db, null, projectId)).rejects.toThrow(
        UnauthorizedError,
      );
    });

    it("担当者をタスクごとに名前順でまとめ、担当者のいないタスクは含めない", async () => {
      const second = await insertTask();
      await insertTask();
      await setTaskAssignees(handle.db, SESSION, taskId, ["carol", "alice"]);
      await setTaskAssignees(handle.db, SESSION, second.id, ["bob"]);

      expect(await listAssigneesByTaskId(handle.db, SESSION, projectId)).toEqual({
        [taskId]: ["alice", "carol"],
        [second.id]: ["bob"],
      });
    });

    it("他プロジェクトのタスクと削除済みタスクの担当者は含めない", async () => {
      const [otherProject] = await handle.db.insert(projects).values({ name: "他" }).returning();
      const foreign = await insertTask({ projectId: otherProject!.id });
      const deleted = await insertTask();
      await setTaskAssignees(handle.db, SESSION, foreign.id, ["mallory"]);
      await setTaskAssignees(handle.db, SESSION, deleted.id, ["dave"]);
      await handle.db.update(tasks).set({ deletedAt: new Date() }).where(eq(tasks.id, deleted.id));

      expect(await listAssigneesByTaskId(handle.db, SESSION, projectId)).toEqual({});
    });
  });

  describe("setTaskAssignees", () => {
    it("ログインしていなければ UnauthorizedError を投げる", async () => {
      await expect(setTaskAssignees(handle.db, null, taskId, ["a"])).rejects.toThrow(
        UnauthorizedError,
      );
    });

    it("存在しないタスクは NotFoundError を投げる", async () => {
      await expect(setTaskAssignees(handle.db, SESSION, "nonexistent", ["a"])).rejects.toThrow(
        NotFoundError,
      );
    });

    it("何も居ない状態から担当者を追加できる", async () => {
      await setTaskAssignees(handle.db, SESSION, taskId, ["alice", "bob"]);

      const result = await assigneesOf(taskId);
      expect(result).toEqual(["alice", "bob"]);
    });

    it("一覧を置き換えると、いない分は削除され新しい分だけ追加される", async () => {
      await setTaskAssignees(handle.db, SESSION, taskId, ["alice", "bob"]);

      await setTaskAssignees(handle.db, SESSION, taskId, ["bob", "carol"]);

      const result = await assigneesOf(taskId);
      expect(result).toEqual(["bob", "carol"]);
    });

    it("空配列を渡すと全員解除される", async () => {
      await setTaskAssignees(handle.db, SESSION, taskId, ["alice", "bob"]);

      await setTaskAssignees(handle.db, SESSION, taskId, []);

      const result = await assigneesOf(taskId);
      expect(result).toEqual([]);
    });

    it("重複した userId を渡しても1件だけ登録される", async () => {
      await setTaskAssignees(handle.db, SESSION, taskId, ["alice", "alice"]);

      const result = await assigneesOf(taskId);
      expect(result).toEqual(["alice"]);
    });

    it("既に同じ一覧を渡しても例外にならない（変更なし）", async () => {
      await setTaskAssignees(handle.db, SESSION, taskId, ["alice"]);

      await expect(
        setTaskAssignees(handle.db, SESSION, taskId, ["alice"]),
      ).resolves.toBeUndefined();

      const result = await assigneesOf(taskId);
      expect(result).toEqual(["alice"]);
    });

    it("他のタスクの担当者には影響しない", async () => {
      const otherTask = await insertTask({ title: "他タスク" });
      await setTaskAssignees(handle.db, SESSION, otherTask.id, ["dave"]);

      await setTaskAssignees(handle.db, SESSION, taskId, ["alice"]);

      const otherResult = await assigneesOf(otherTask.id);
      expect(otherResult).toEqual(["dave"]);
    });
  });
});
