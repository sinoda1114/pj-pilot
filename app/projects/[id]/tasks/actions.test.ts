import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type DbHandle } from "../../../../lib/db/client";
import { projects, taskAssignees, tasks } from "../../../../lib/db/schema";
import type { AuthSession } from "../../../../lib/auth/types";

const state = vi.hoisted(() => ({
  db: undefined as unknown,
  session: null as AuthSession | null,
}));

vi.mock("../../../../lib/db", () => ({
  get db() {
    return state.db;
  },
}));

vi.mock("../../../../lib/auth/session", () => ({
  getSession: async () => state.session,
}));

// `revalidatePath` は Next.js のリクエストスコープ（static generation store）を
// 前提にしており、Next サーバー外（vitest）から直接呼ぶと例外になるためモックする。
vi.mock("next/cache", () => ({
  revalidatePath: () => {},
}));

const { createTaskAction, updateTaskAction, deleteTaskAction, setTaskAssigneesAction } =
  await import("./actions");

describe("app/projects/[id]/tasks/actions", () => {
  let dir: string;
  let handle: DbHandle;
  let projectId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "pj-pilot-tasks-actions-test-"));
    handle = createDb(`file:${join(dir, "test.db")}`);
    await migrate(handle.db, { migrationsFolder: "./drizzle" });
    state.db = handle.db;

    const [project] = await handle.db.insert(projects).values({ name: "P" }).returning();
    if (!project) {
      throw new Error("Failed to create test project");
    }
    projectId = project.id;
  });

  afterAll(() => {
    try {
      handle.client.close();
    } finally {
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  afterEach(() => {
    state.session = null;
  });

  describe("createTaskAction", () => {
    it("未ログインなら ok:false を返す", async () => {
      const result = await createTaskAction(
        projectId,
        { title: "T", startDate: "2026-08-01", endDate: "2026-08-05" },
        [],
      );
      expect(result.ok).toBe(false);
    });

    it("タイトルが空文字なら ok:false を返す", async () => {
      state.session = { userId: "u1" };
      const result = await createTaskAction(
        projectId,
        { title: "   ", startDate: "2026-08-01", endDate: "2026-08-05" },
        [],
      );
      expect(result).toEqual({ ok: false, message: "タイトルは必須です" });
    });

    it("不正な priority を渡すと ok:false を返す（マスアサインメント対策）", async () => {
      state.session = { userId: "u1" };
      const result = await createTaskAction(
        projectId,
        {
          title: "T",
          startDate: "2026-08-01",
          endDate: "2026-08-05",
          priority: "not-a-priority",
        },
        [],
      );
      expect(result).toEqual({ ok: false, message: "優先度の値が不正です" });
    });

    it("進捗が範囲外（101）なら ok:false を返す", async () => {
      state.session = { userId: "u1" };
      const result = await createTaskAction(
        projectId,
        { title: "T", startDate: "2026-08-01", endDate: "2026-08-05", progress: 101 },
        [],
      );
      expect(result.ok).toBe(false);
    });

    it("担当者が上限（50人）を超えると ok:false を返す", async () => {
      state.session = { userId: "u1" };
      const tooMany = Array.from({ length: 51 }, (_, i) => `user-${i}`);
      const result = await createTaskAction(
        projectId,
        { title: "T", startDate: "2026-08-01", endDate: "2026-08-05" },
        tooMany,
      );
      expect(result.ok).toBe(false);
    });

    it("担当者に文字列以外が混ざっていると ok:false を返す", async () => {
      state.session = { userId: "u1" };
      const result = await createTaskAction(
        projectId,
        { title: "T", startDate: "2026-08-01", endDate: "2026-08-05" },
        ["ok-user", 123],
      );
      expect(result.ok).toBe(false);
    });

    it("画面が許可していない type / deletedAt 等の余剰フィールドは無視される", async () => {
      state.session = { userId: "u1" };
      const result = await createTaskAction(
        projectId,
        {
          title: "T",
          startDate: "2026-08-01",
          endDate: "2026-08-05",
          type: "milestone",
          deletedAt: new Date(),
          projectId: "other-project",
        },
        [],
      );
      if (!result.ok || !result.taskId) {
        throw new Error("unreachable");
      }

      const [created] = await handle.db.select().from(tasks).where(eq(tasks.id, result.taskId));
      expect(created).toMatchObject({ type: "task", deletedAt: null, projectId });
    });

    it("正常な入力でタスクと担当者（重複排除済み）を作成する", async () => {
      state.session = { userId: "u1" };
      const result = await createTaskAction(
        projectId,
        { title: "設計", startDate: "2026-08-01", endDate: "2026-08-05", priority: "high" },
        ["alice", "bob", "alice"],
      );
      expect(result.ok).toBe(true);
      if (!result.ok || !result.taskId) {
        throw new Error("unreachable");
      }

      const assignees = await handle.db
        .select()
        .from(taskAssignees)
        .where(eq(taskAssignees.taskId, result.taskId));
      expect(assignees.map((a) => a.userId).sort()).toEqual(["alice", "bob"]);
    });

    it("M5 #30: isPinned:true を指定するとピン留めされた状態で作成される", async () => {
      state.session = { userId: "u1" };
      const result = await createTaskAction(
        projectId,
        { title: "ピン留めタスク", startDate: "2026-08-01", endDate: "2026-08-05", isPinned: true },
        [],
      );
      expect(result.ok).toBe(true);
      if (!result.ok || !result.taskId) {
        throw new Error("unreachable");
      }

      const [created] = await handle.db.select().from(tasks).where(eq(tasks.id, result.taskId));
      expect(created?.isPinned).toBe(true);
    });

    it("M5 #30: isPinned に真偽値以外を渡すと ok:false を返す", async () => {
      state.session = { userId: "u1" };
      const result = await createTaskAction(
        projectId,
        {
          title: "T",
          startDate: "2026-08-01",
          endDate: "2026-08-05",
          isPinned: "yes",
        },
        [],
      );
      expect(result).toEqual({ ok: false, message: "ピン留めの指定が不正です" });
    });
  });

  describe("updateTaskAction", () => {
    it("存在しないタスクIDなら ok:false を返す", async () => {
      state.session = { userId: "u1" };
      const result = await updateTaskAction(
        projectId,
        "nonexistent-task",
        { title: "T", startDate: "2026-08-01", endDate: "2026-08-05" },
        [],
      );
      expect(result.ok).toBe(false);
    });

    it("正常な入力でタスクを更新できる", async () => {
      state.session = { userId: "u1" };
      const created = await createTaskAction(
        projectId,
        { title: "元タイトル", startDate: "2026-08-01", endDate: "2026-08-05" },
        [],
      );
      if (!created.ok || !created.taskId) {
        throw new Error("unreachable");
      }

      const result = await updateTaskAction(
        projectId,
        created.taskId,
        {
          title: "更新後タイトル",
          startDate: "2026-08-01",
          endDate: "2026-08-05",
          status: "in_progress",
        },
        ["carol"],
      );
      expect(result).toEqual({ ok: true });

      const assignees = await handle.db
        .select()
        .from(taskAssignees)
        .where(eq(taskAssignees.taskId, created.taskId));
      expect(assignees.map((a) => a.userId)).toEqual(["carol"]);
    });

    it("M5 #30: isPinned を更新できる", async () => {
      state.session = { userId: "u1" };
      const created = await createTaskAction(
        projectId,
        { title: "元タイトル", startDate: "2026-08-01", endDate: "2026-08-05" },
        [],
      );
      if (!created.ok || !created.taskId) {
        throw new Error("unreachable");
      }

      const result = await updateTaskAction(
        projectId,
        created.taskId,
        { title: "元タイトル", startDate: "2026-08-01", endDate: "2026-08-05", isPinned: true },
        [],
      );
      expect(result).toEqual({ ok: true });

      const [updated] = await handle.db.select().from(tasks).where(eq(tasks.id, created.taskId));
      expect(updated?.isPinned).toBe(true);
    });
  });

  /** 返すメッセージが分かれると、その ID が存在するかを未ログインの相手に教えてしまう。 */
  describe("未ログイン", () => {
    it.each([
      ["updateTaskAction", (id: string) => updateTaskAction(projectId, id, { title: "" }, [])],
      ["deleteTaskAction", (id: string) => deleteTaskAction(projectId, id)],
      ["setTaskAssigneesAction", (id: string) => setTaskAssigneesAction(projectId, id, [])],
    ])("%s は、存在するタスクでも存在しないタスクでも同じメッセージを返す", async (_, run) => {
      state.session = { userId: "u1" };
      const created = await createTaskAction(
        projectId,
        { title: "T", startDate: "2026-08-01", endDate: "2026-08-05" },
        [],
      );
      if (!created.ok || !created.taskId) {
        throw new Error("unreachable");
      }

      state.session = null;

      const existing = await run(created.taskId);
      expect(existing).toEqual({ ok: false, message: "ログインが必要です" });
      expect(await run("does-not-exist")).toEqual(existing);
    });
  });

  describe("変えた項目だけの更新", () => {
    async function createWithAssignee() {
      state.session = { userId: "u1" };
      const created = await createTaskAction(
        projectId,
        { title: "元タイトル", startDate: "2026-08-01", endDate: "2026-08-05", progress: 80 },
        ["alice"],
      );
      if (!created.ok || !created.taskId) {
        throw new Error("unreachable");
      }
      return created.taskId;
    }

    it("題名だけを渡すと、進捗・日付・担当者は変わらない", async () => {
      const taskId = await createWithAssignee();

      const result = await updateTaskAction(projectId, taskId, { title: "新タイトル" }, undefined);

      expect(result).toEqual({ ok: true });
      const [updated] = await handle.db.select().from(tasks).where(eq(tasks.id, taskId));
      expect(updated).toMatchObject({
        title: "新タイトル",
        startDate: "2026-08-01",
        endDate: "2026-08-05",
        progress: 80,
      });
      const assignees = await handle.db
        .select()
        .from(taskAssignees)
        .where(eq(taskAssignees.taskId, taskId));
      expect(assignees.map((a) => a.userId)).toEqual(["alice"]);
    });

    it("終了日だけを渡しても、保存済みの開始日より前なら拒否する", async () => {
      const taskId = await createWithAssignee();

      const result = await updateTaskAction(
        projectId,
        taskId,
        { endDate: "2026-07-01" },
        undefined,
      );

      expect(result).toEqual({ ok: false, message: "終了日は開始日以降である必要があります" });
    });

    it("作成では題名・開始日・終了日を省略できない", async () => {
      state.session = { userId: "u1" };
      const complete = { title: "T", startDate: "2026-08-01", endDate: "2026-08-05" };

      for (const key of ["title", "startDate", "endDate"] as const) {
        const result = await createTaskAction(projectId, { ...complete, [key]: undefined }, []);
        expect(result.ok).toBe(false);
      }
    });
  });

  describe("担当者の保存に失敗したとき", () => {
    async function withFailingAssigneeInsert(run: () => Promise<void>) {
      await handle.client.execute(
        "CREATE TRIGGER fail_assignee BEFORE INSERT ON task_assignees BEGIN SELECT RAISE(ABORT, 'boom'); END",
      );
      try {
        await run();
      } finally {
        await handle.client.execute("DROP TRIGGER fail_assignee");
      }
    }

    it("作成したタスクも残らず、再試行しても重複しない", async () => {
      state.session = { userId: "u1" };
      const input = { title: "重複確認", startDate: "2026-08-01", endDate: "2026-08-05" };

      await withFailingAssigneeInsert(async () => {
        await expect(createTaskAction(projectId, input, ["alice"])).rejects.toThrow();
      });
      expect((await createTaskAction(projectId, input, ["alice"])).ok).toBe(true);

      const rows = await handle.db.select().from(tasks).where(eq(tasks.title, "重複確認"));
      expect(rows).toHaveLength(1);
    });

    it("更新したタスクの項目も元のまま残る", async () => {
      state.session = { userId: "u1" };
      const created = await createTaskAction(
        projectId,
        { title: "変更前", startDate: "2026-08-01", endDate: "2026-08-05" },
        [],
      );
      const taskId = created.taskId!;

      await withFailingAssigneeInsert(async () => {
        await expect(
          updateTaskAction(projectId, taskId, { title: "変更後" }, ["alice"]),
        ).rejects.toThrow();
      });

      const [row] = await handle.db.select().from(tasks).where(eq(tasks.id, taskId));
      expect(row?.title).toBe("変更前");
    });
  });

  it("担当者に制御文字が含まれていれば ok:false を返す", async () => {
    state.session = { userId: "u1" };
    const result = await createTaskAction(
      projectId,
      { title: "T", startDate: "2026-08-01", endDate: "2026-08-05" },
      ["alice", "alice\u0000"],
    );
    expect(result).toEqual({ ok: false, message: "担当者に使用できない文字が含まれています" });
  });

  describe("deleteTaskAction", () => {
    it("子タスクを持つタスクは mode 指定なしだと ok:false を返す", async () => {
      state.session = { userId: "u1" };
      const parent = await createTaskAction(
        projectId,
        { title: "親", startDate: "2026-08-01", endDate: "2026-08-05" },
        [],
      );
      if (!parent.ok || !parent.taskId) {
        throw new Error("unreachable");
      }

      // 子タスクの作成は lib/tasks/service を直接使う
      // （actions.ts は画面から parentId を受け付けないため）。
      const { createTask } = await import("../../../../lib/tasks/service");
      await createTask(handle.db, { userId: "u1" }, projectId, {
        title: "子",
        startDate: "2026-08-01",
        endDate: "2026-08-02",
        parentId: parent.taskId,
      });

      const blocked = await deleteTaskAction(projectId, parent.taskId);
      expect(blocked.ok).toBe(false);

      const subtreeDeleted = await deleteTaskAction(projectId, parent.taskId, "subtree");
      expect(subtreeDeleted).toEqual({ ok: true });
    });
  });

  describe("setTaskAssigneesAction", () => {
    it("不正な担当者IDが混じっていれば ok:false を返す", async () => {
      state.session = { userId: "u1" };
      const created = await createTaskAction(
        projectId,
        { title: "T", startDate: "2026-08-01", endDate: "2026-08-05" },
        [],
      );
      if (!created.ok || !created.taskId) {
        throw new Error("unreachable");
      }

      const result = await setTaskAssigneesAction(projectId, created.taskId, ["ok-user", 123]);
      expect(result.ok).toBe(false);
    });
  });

  /**
   * Server Action は任意の引数で直接呼べる。突き合わせを省くと、他プロジェクトのタスクや、
   * 削除済みプロジェクトに残るタスク（PJ の削除では消えない）を誰でも操作できてしまう。
   */
  describe("プロジェクト境界の検証", () => {
    it("別プロジェクトのタスクは更新・削除・担当者変更のいずれもできない", async () => {
      state.session = { userId: "u1" };

      const [otherProject] = await handle.db.insert(projects).values({ name: "OTHER" }).returning();
      if (!otherProject) throw new Error("unreachable");

      const created = await createTaskAction(
        otherProject.id,
        { title: "VICTIM", startDate: "2026-08-01", endDate: "2026-08-05" },
        [],
      );
      if (!created.ok || !created.taskId) throw new Error("unreachable");
      const victimId = created.taskId;

      const updated = await updateTaskAction(
        projectId,
        victimId,
        { title: "HACKED", startDate: "2030-01-01", endDate: "2030-01-02" },
        [],
      );
      expect(updated.ok).toBe(false);

      const assigned = await setTaskAssigneesAction(projectId, victimId, ["attacker"]);
      expect(assigned.ok).toBe(false);

      const deleted = await deleteTaskAction(projectId, victimId);
      expect(deleted.ok).toBe(false);

      const [row] = await handle.db.select().from(tasks).where(eq(tasks.id, victimId));
      expect(row?.title).toBe("VICTIM");
      expect(row?.deletedAt).toBeNull();
      const assignees = await handle.db
        .select()
        .from(taskAssignees)
        .where(eq(taskAssignees.taskId, victimId));
      expect(assignees).toEqual([]);
    });

    it("論理削除されたプロジェクトのタスクは操作できない", async () => {
      state.session = { userId: "u1" };

      const [doomed] = await handle.db.insert(projects).values({ name: "DOOMED" }).returning();
      if (!doomed) throw new Error("unreachable");

      const created = await createTaskAction(
        doomed.id,
        { title: "KEEP", startDate: "2026-08-01", endDate: "2026-08-05" },
        [],
      );
      if (!created.ok || !created.taskId) throw new Error("unreachable");
      const taskId = created.taskId;

      // owner が PJ を削除した状態（deleteProject は配下タスクには触れない）
      await handle.db
        .update(projects)
        .set({ deletedAt: new Date() })
        .where(eq(projects.id, doomed.id));

      const updated = await updateTaskAction(
        doomed.id,
        taskId,
        { title: "REVIVED", startDate: "2026-08-01", endDate: "2026-08-05" },
        [],
      );
      expect(updated.ok).toBe(false);

      const deleted = await deleteTaskAction(doomed.id, taskId);
      expect(deleted.ok).toBe(false);

      const [row] = await handle.db.select().from(tasks).where(eq(tasks.id, taskId));
      expect(row?.title).toBe("KEEP");
      expect(row?.deletedAt).toBeNull();
    });
  });
});
