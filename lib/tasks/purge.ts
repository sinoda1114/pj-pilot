/**
 * ゴミ箱の物理削除（docs/IMPLEMENTATION_PLAN.md §4.4(a)(b)、決定 D-05）。
 *
 * Turso（HTTP接続）は外部キー制約の ON DELETE CASCADE に頼れないため、関連行の削除を
 * `db.batch()`（暗黙のトランザクション）の中で順に行う。
 *
 * 削除済みプロジェクトの配下タスクは、個別に `deleted_at` が入っているかを問わず削除する。
 * そうしないと、画面から見えないタスクが残り続ける。
 *
 * 対象を先に SELECT で確定すると、その間に復元されたタスクまで消してしまう。そのため
 * 各 DELETE の `WHERE` に条件式を持たせ、件数も `.returning()` で実際に削除した行から数える。
 */

import { and, inArray, isNotNull, lt, or, type SQL } from "drizzle-orm";
import type { LibSQLDatabase } from "drizzle-orm/libsql";
import { projectMembers, projects, taskAssignees, taskDependencies, tasks } from "../db/schema";
import type * as schema from "../db/schema";

const TRASH_RETENTION_DAYS = 30;

export interface PurgeTrashResult {
  purgedProjectCount: number;
  purgedTaskCount: number;
  purgedAssigneeCount: number;
  purgedDependencyCount: number;
  purgedMemberCount: number;
}

export function trashCutoffDate(now: Date): Date {
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - TRASH_RETENTION_DAYS);
  return cutoff;
}

/**
 * 30日超前に論理削除されたプロジェクト・タスクを物理削除する。
 *
 * `db` には `LibSQLDatabase`（`batch()` を持つ）を要求する。`lib/db/queries.ts` の
 * 共通型 `Db`（`BaseSQLiteDatabase`）は `transaction` のコールバック引数と互換にするため
 * `batch` を持たない設計になっており、ここでは使えない。
 */
export async function purgeExpiredTrash(
  db: LibSQLDatabase<typeof schema>,
  now: Date = new Date(),
): Promise<PurgeTrashResult> {
  const cutoff = trashCutoffDate(now);

  const isExpiredProject = and(isNotNull(projects.deletedAt), lt(projects.deletedAt, cutoff)) as SQL;
  const expiredProjectIds = db.select({ id: projects.id }).from(projects).where(isExpiredProject);

  const isTaskToPurge = or(
    and(isNotNull(tasks.deletedAt), lt(tasks.deletedAt, cutoff)),
    inArray(tasks.projectId, expiredProjectIds),
  ) as SQL;
  const taskIdsToPurge = db.select({ id: tasks.id }).from(tasks).where(isTaskToPurge);

  // projects は最後に削除する。それより前の文の `expiredProjectIds` が projects の行を参照するため。
  const [, deletedAssignees, deletedDependencies, deletedTasks, deletedMembers, deletedProjects] =
    await db.batch([
      // 物理削除されるタスクを親に持つ**残存**タスクの `parent_id` を先に外す。
      //
      // 本番（Turso の HTTP 接続）は接続ごとに `PRAGMA foreign_keys = ON` を担保できず
      // FK が無言で効かない（リスク R-7）。そのため「親の deleted_at が子より古い」
      // データが1件でもあると、親だけ先に物理削除されて子の `parent_id` が宙吊りになる。
      // ローカル（ファイル DB）は FK が既定で有効なので、同じ状況で cron が
      // `SQLITE_CONSTRAINT` で落ちる。**環境ごとに壊れ方が違う**ので、FK に頼らず
      // アプリ層で明示的に外す（§4.4 の方針）。
      // `tasks` の DELETE より前に置くこと。
      db
        .update(tasks)
        .set({ parentId: null })
        .where(inArray(tasks.parentId, taskIdsToPurge))
        .returning({ id: tasks.id }),
      db
        .delete(taskAssignees)
        .where(inArray(taskAssignees.taskId, taskIdsToPurge))
        .returning({ taskId: taskAssignees.taskId }),
      db
        .delete(taskDependencies)
        .where(
          or(
            inArray(taskDependencies.predecessorId, taskIdsToPurge),
            inArray(taskDependencies.successorId, taskIdsToPurge),
          ),
        )
        .returning({ id: taskDependencies.id }),
      db.delete(tasks).where(isTaskToPurge).returning({ id: tasks.id }),
      db
        .delete(projectMembers)
        .where(inArray(projectMembers.projectId, expiredProjectIds))
        .returning({ userId: projectMembers.userId }),
      db.delete(projects).where(isExpiredProject).returning({ id: projects.id }),
    ]);

  return {
    purgedProjectCount: deletedProjects.length,
    purgedTaskCount: deletedTasks.length,
    purgedAssigneeCount: deletedAssignees.length,
    purgedDependencyCount: deletedDependencies.length,
    purgedMemberCount: deletedMembers.length,
  };
}
