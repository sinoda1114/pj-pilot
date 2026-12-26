import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb, type DbHandle } from "../../../../lib/db/client";
import { projects, tasks } from "../../../../lib/db/schema";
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

vi.mock("next/cache", () => ({
  revalidatePath: () => {},
}));

const { restoreTaskAction } = await import("./actions");

describe("app/projects/[id]/trash/actions", () => {
  let dir: string;
  let handle: DbHandle;
  let projectId: string;
  let taskId: string;

  async function addDeletedTask(inProjectId: string): Promise<string> {
    const [task] = await handle.db
      .insert(tasks)
      .values({
        projectId: inProjectId,
        title: "A",
        startDate: "2026-08-01",
        endDate: "2026-08-05",
        deletedAt: new Date(),
      })
      .returning();
    return task!.id;
  }

  async function isInTrash(id: string): Promise<boolean> {
    const [task] = await handle.db.select().from(tasks).where(eq(tasks.id, id));
    return task!.deletedAt !== null;
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "pj-pilot-trash-actions-test-"));
    handle = createDb(`file:${join(dir, "test.db")}`);
    await migrate(handle.db, { migrationsFolder: "./drizzle" });
    state.db = handle.db;
    state.session = { userId: "u1" };

    const [project] = await handle.db.insert(projects).values({ name: "P" }).returning();
    projectId = project!.id;
    taskId = await addDeletedTask(projectId);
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

  it("ゴミ箱のタスクを復元する", async () => {
    expect(await restoreTaskAction(projectId, taskId)).toEqual({ ok: true });
    expect(await isInTrash(taskId)).toBe(false);
  });

  /** 返すメッセージが分かれると、その ID が存在するかを未ログインの相手に教えてしまう。 */
  it("未ログインなら、存在するタスクでも存在しないタスクでも同じメッセージを返す", async () => {
    state.session = null;

    const existing = await restoreTaskAction(projectId, taskId);

    expect(existing).toEqual({ ok: false, message: "ログインが必要です" });
    expect(await restoreTaskAction(projectId, "does-not-exist")).toEqual(existing);
    expect(await isInTrash(taskId)).toBe(true);
  });

  it("他のプロジェクトのタスクは復元しない", async () => {
    const [other] = await handle.db.insert(projects).values({ name: "Other" }).returning();
    const foreignId = await addDeletedTask(other!.id);

    expect(await restoreTaskAction(projectId, foreignId)).toMatchObject({ ok: false });
    expect(await isInTrash(foreignId)).toBe(true);
  });

  it("削除済みのプロジェクトのタスクは復元しない", async () => {
    await handle.db
      .update(projects)
      .set({ deletedAt: new Date() })
      .where(eq(projects.id, projectId));

    expect(await restoreTaskAction(projectId, taskId)).toMatchObject({ ok: false });
    expect(await isInTrash(taskId)).toBe(true);
  });

  it("予期しないエラーは握りつぶさず再 throw する", async () => {
    state.db = {
      select: () => {
        throw new TypeError("想定外の障害");
      },
    } as never;

    await expect(restoreTaskAction(projectId, taskId)).rejects.toThrow(TypeError);
  });
});
