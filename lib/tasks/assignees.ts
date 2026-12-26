/** 担当者は自由入力のラベルなので、`user` に実在するかは確かめない（lib/db/schema/app.ts 参照）。 */

import { and, eq, inArray } from "drizzle-orm";
import { requireLogin } from "../auth/authz";
import type { AuthSession } from "../auth/types";
import { getActiveTask, listActiveTaskAssigneesByProject, type Db } from "../db/queries";
import { taskAssignees } from "../db/schema";
import { NotFoundError } from "../errors";

/** プロジェクトの生存タスクの担当者を、タスク ID ごとにまとめて返す。担当者のいないタスクは含まない。 */
export async function listAssigneesByTaskId(
  db: Db,
  session: AuthSession | null,
  projectId: string,
): Promise<Record<string, string[]>> {
  requireLogin(session);

  const assigneesByTaskId: Record<string, string[]> = {};
  for (const { taskId, userId } of await listActiveTaskAssigneesByProject(db, projectId)) {
    (assigneesByTaskId[taskId] ??= []).push(userId);
  }
  return assigneesByTaskId;
}

export async function setTaskAssignees(
  db: Db,
  session: AuthSession | null,
  taskId: string,
  userIds: string[],
): Promise<void> {
  requireLogin(session);

  const task = await getActiveTask(db, taskId);
  if (!task) {
    throw new NotFoundError("タスクが見つかりません");
  }

  const desiredSet = new Set(userIds);

  await db.transaction(async (tx) => {
    const current = await tx.select().from(taskAssignees).where(eq(taskAssignees.taskId, taskId));
    const currentUserIds = new Set(current.map((row) => row.userId));

    // 差分を JS 側で計算してから delete/insert する。`inArray`/`notInArray` に
    // 空配列を渡した場合の SQL 生成に依存しないため、境界条件を考えずに済む。
    const toRemove = current.map((row) => row.userId).filter((userId) => !desiredSet.has(userId));
    const toInsert = [...desiredSet].filter((userId) => !currentUserIds.has(userId));

    if (toRemove.length > 0) {
      await tx
        .delete(taskAssignees)
        .where(and(eq(taskAssignees.taskId, taskId), inArray(taskAssignees.userId, toRemove)));
    }
    if (toInsert.length > 0) {
      await tx.insert(taskAssignees).values(toInsert.map((userId) => ({ taskId, userId })));
    }
  });
}
