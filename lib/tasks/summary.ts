/** 内部ヘルパーなので認可は確かめない。呼び出し元でログインを確認しておくこと。 */

import { listAllTasksByProject, type Db } from "../db/queries";
import { toScheduleTasks } from "../scheduling/adapter";
import { persistPropagateResult } from "../scheduling/persist";
import { aggregateAncestorSummaries } from "../scheduling/propagate";

/**
 * `taskIds` の祖先のうち生存しているサマリーの進捗と工数を、直接の子から集計し直して保存する。
 *
 * 呼び出し元は「元に戻す」（`undoDateChangesAction`）だけ。タスクの作成・更新・削除からは
 * 呼ばれないため、Drawer で子の工数や進捗を変えても親は再集計されない（決定 D-11 に対する未接続）。
 */
export async function recomputeAndPersistAncestorSummaries(
  db: Db,
  projectId: string,
  taskIds: string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    const projectTasks = toScheduleTasks(await listAllTasksByProject(tx, projectId));
    await persistPropagateResult(tx, {
      changes: [],
      skipped: [],
      summaryUpdates: aggregateAncestorSummaries(taskIds, projectTasks),
    });
  });
}
