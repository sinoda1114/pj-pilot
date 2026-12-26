import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UnauthorizedError } from "../auth/errors";
import { createDb, type DbHandle } from "../db/client";
import { projects, tasks } from "../db/schema";
import { NotFoundError, ValidationError } from "../errors";
import { createDependency, deleteDependency, listDependencies } from "./service";

const SESSION = { userId: "u1" };

describe("dependencies/service", () => {
  let dir: string;
  let handle: DbHandle;
  let projectId: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "pj-pilot-dependencies-test-"));
    // busyTimeoutMs: 0（SQLite の既定＝即エラー）を明示する。このファイルには
    // 「同一プロセス内で依存を並行作成して循環参照を狙う」TOCTOU 検証テストがあり、
    // busy timeout があると待機中にイベントループごと止まって相手の
    // トランザクションが進めず、タイムアウト分だけ固まってから結局失敗する
    // （lib/db/client.ts の CreateDbOptions 参照）。
    handle = createDb(`file:${join(dir, "test.db")}`, undefined, { busyTimeoutMs: 0 });
    await migrate(handle.db, { migrationsFolder: "./drizzle" });

    const [project] = await handle.db.insert(projects).values({ name: "P" }).returning();
    if (!project) {
      throw new Error("Failed to create test project");
    }
    projectId = project.id;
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

  async function insertTask(title: string, overrides: Partial<typeof tasks.$inferInsert> = {}) {
    const [task] = await handle.db
      .insert(tasks)
      .values({
        projectId,
        title,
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

  describe("createDependency", () => {
    it("ログインしていなければ UnauthorizedError を投げる", async () => {
      const a = await insertTask("A");
      const b = await insertTask("B");
      await expect(createDependency(handle.db, null, projectId, a.id, b.id)).rejects.toThrow(
        UnauthorizedError,
      );
    });

    it("存在しないプロジェクトは NotFoundError を投げる", async () => {
      const a = await insertTask("A");
      const b = await insertTask("B");
      await expect(
        createDependency(handle.db, SESSION, "nonexistent-project", a.id, b.id),
      ).rejects.toThrow(NotFoundError);
    });

    it("依存を作成できる", async () => {
      const a = await insertTask("A");
      const b = await insertTask("B");

      const dependency = await createDependency(handle.db, SESSION, projectId, a.id, b.id);

      expect(dependency.predecessorId).toBe(a.id);
      expect(dependency.successorId).toBe(b.id);
      expect(dependency.type).toBe("FS");
    });

    it("自分自身への依存は ValidationError を投げる", async () => {
      const a = await insertTask("A");

      await expect(createDependency(handle.db, SESSION, projectId, a.id, a.id)).rejects.toThrow(
        ValidationError,
      );
    });

    it("存在しない先行タスクは NotFoundError を投げる", async () => {
      const b = await insertTask("B");
      await expect(
        createDependency(handle.db, SESSION, projectId, "nonexistent-task", b.id),
      ).rejects.toThrow(NotFoundError);
    });

    it("存在しない後続タスクは NotFoundError を投げる", async () => {
      const a = await insertTask("A");
      await expect(
        createDependency(handle.db, SESSION, projectId, a.id, "nonexistent-task"),
      ).rejects.toThrow(NotFoundError);
    });

    it("他プロジェクトのタスクを先行にすると ValidationError を投げる", async () => {
      const [otherProject] = await handle.db.insert(projects).values({ name: "他PJ" }).returning();
      if (!otherProject) {
        throw new Error("Failed to create other project");
      }
      const [otherTask] = await handle.db
        .insert(tasks)
        .values({
          projectId: otherProject.id,
          title: "他PJのタスク",
          startDate: "2026-08-01",
          endDate: "2026-08-05",
        })
        .returning();
      if (!otherTask) {
        throw new Error("Failed to create other task");
      }
      const b = await insertTask("B");

      await expect(
        createDependency(handle.db, SESSION, projectId, otherTask.id, b.id),
      ).rejects.toThrow(ValidationError);
    });

    it("他プロジェクトのタスクを後続にすると ValidationError を投げる", async () => {
      // 先行タスク側（既存テスト）と後続タスク側は別々の分岐。片方だけ検証していると、
      // 後続側のチェックを消しても気づけずプロジェクトをまたいだ依存が作れてしまう。
      const [otherProject] = await handle.db.insert(projects).values({ name: "他PJ" }).returning();
      if (!otherProject) {
        throw new Error("Failed to create other project");
      }
      const [otherTask] = await handle.db
        .insert(tasks)
        .values({
          projectId: otherProject.id,
          title: "他PJのタスク",
          startDate: "2026-08-01",
          endDate: "2026-08-05",
        })
        .returning();
      if (!otherTask) {
        throw new Error("Failed to create other task");
      }
      const a = await insertTask("A");

      await expect(
        createDependency(handle.db, SESSION, projectId, a.id, otherTask.id),
      ).rejects.toThrow(ValidationError);

      const created = await listDependencies(handle.db, SESSION, projectId);
      expect(created).toEqual([]);
    });

    it("同じ依存を重複して作成すると ValidationError を投げる", async () => {
      const a = await insertTask("A");
      const b = await insertTask("B");
      await createDependency(handle.db, SESSION, projectId, a.id, b.id);

      await expect(createDependency(handle.db, SESSION, projectId, a.id, b.id)).rejects.toThrow(
        ValidationError,
      );
    });

    it("§5.2: 循環参照になる依存は ValidationError を投げる", async () => {
      const a = await insertTask("A");
      const b = await insertTask("B");
      const c = await insertTask("C");
      await createDependency(handle.db, SESSION, projectId, a.id, b.id);
      await createDependency(handle.db, SESSION, projectId, b.id, c.id);

      // A→B→C が既にある状態で C→A を足すと循環になる
      await expect(createDependency(handle.db, SESSION, projectId, c.id, a.id)).rejects.toThrow(
        ValidationError,
      );
    });

    it("ゴミ箱のタスクを経由する循環なら、原因のタスク名を伝えて拒否する", async () => {
      const a = await insertTask("A");
      const trashed = await insertTask("消したタスク");
      const b = await insertTask("B");
      await createDependency(handle.db, SESSION, projectId, a.id, trashed.id);
      await createDependency(handle.db, SESSION, projectId, trashed.id, b.id);
      await handle.db.update(tasks).set({ deletedAt: new Date() }).where(eq(tasks.id, trashed.id));

      await expect(createDependency(handle.db, SESSION, projectId, b.id, a.id)).rejects.toThrow(
        "ゴミ箱にある「消したタスク」を復元すると循環参照になるため、この依存は追加できません",
      );
    });

    it("トランザクション: 並行して作成しても循環参照は成立しない（Amazon Q レビュー指摘の TOCTOU 対策の検証）", async () => {
      const a = await insertTask("A");
      const b = await insertTask("B");
      const c = await insertTask("C");
      // 既存: A→B。ここに並行して B→C と C→A を追加しようとすると、
      // どちらも「相手がまだ見えていない」状態で検証が通ってしまい、
      // 両方コミットされれば A→B→C→A の循環になってしまう。
      await createDependency(handle.db, SESSION, projectId, a.id, b.id);

      const results = await Promise.allSettled([
        createDependency(handle.db, SESSION, projectId, b.id, c.id),
        createDependency(handle.db, SESSION, projectId, c.id, a.id),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");
      // どちらか一方だけが成功し、もう一方は循環参照として拒否されるはず。
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const finalDependencies = await listDependencies(handle.db, SESSION, projectId);
      expect(finalDependencies).toHaveLength(2);
    });
  });

  describe("listDependencies", () => {
    it("ログインしていなければ UnauthorizedError を投げる", async () => {
      await expect(listDependencies(handle.db, null, projectId)).rejects.toThrow(UnauthorizedError);
    });

    it("存在しないプロジェクトは NotFoundError を投げる（空配列で握り潰さない）", async () => {
      await expect(listDependencies(handle.db, SESSION, "nonexistent-project")).rejects.toThrow(
        NotFoundError,
      );
    });

    it("論理削除済みプロジェクトの依存一覧は NotFoundError を投げる", async () => {
      await handle.db
        .update(projects)
        .set({ deletedAt: new Date() })
        .where(eq(projects.id, projectId));

      await expect(listDependencies(handle.db, SESSION, projectId)).rejects.toThrow(NotFoundError);
    });

    it("プロジェクトに紐づく依存を返す", async () => {
      const a = await insertTask("A");
      const b = await insertTask("B");
      await createDependency(handle.db, SESSION, projectId, a.id, b.id);

      const result = await listDependencies(handle.db, SESSION, projectId);

      expect(result).toHaveLength(1);
      expect(result[0]?.predecessorId).toBe(a.id);
    });
  });

  describe("deleteDependency", () => {
    it("ログインしていなければ UnauthorizedError を投げる", async () => {
      const a = await insertTask("A");
      const b = await insertTask("B");
      const dependency = await createDependency(handle.db, SESSION, projectId, a.id, b.id);

      await expect(deleteDependency(handle.db, null, dependency.id)).rejects.toThrow(
        UnauthorizedError,
      );
    });

    it("存在しない依存は NotFoundError を投げる", async () => {
      await expect(deleteDependency(handle.db, SESSION, "nonexistent-dependency")).rejects.toThrow(
        NotFoundError,
      );
    });

    it("依存を削除できる（物理削除）", async () => {
      const a = await insertTask("A");
      const b = await insertTask("B");
      const dependency = await createDependency(handle.db, SESSION, projectId, a.id, b.id);

      await deleteDependency(handle.db, SESSION, dependency.id);

      const result = await listDependencies(handle.db, SESSION, projectId);
      expect(result).toEqual([]);
    });

    it("削除後は同じ依存を再作成できる", async () => {
      const a = await insertTask("A");
      const b = await insertTask("B");
      const dependency = await createDependency(handle.db, SESSION, projectId, a.id, b.id);
      await deleteDependency(handle.db, SESSION, dependency.id);

      await expect(
        createDependency(handle.db, SESSION, projectId, a.id, b.id),
      ).resolves.toBeDefined();
    });
  });
});
