/**
 * サマリータスクの progress/estimatedHours/actualHours を、子タスクの生存状態から
 * 再集計して DB に永続化する（M3 #22 / 決定 D-11）。
 *
 * 集計の数式そのものは lib/scheduling/propagate.ts の `aggregateSummaryValues`
 * （ドラッグ操作による伝播でも使われる）を再利用する。ここではその関数を
 * 「DB 行 → ScheduleTask 相当の最小形」に変換し、祖先チェーンを辿って
 * 永続化する薄い変換層だけを持つ。数式自体を再実装しない。
 *
 * この関数は内部ヘルパーとして設計してあり、requireLogin 等の認可チェックは行わない
 * （lib/tasks/deletion.ts の collectActiveDescendantIds と同じ位置づけ。
 * 呼び出し元の createTask/updateTask/deleteTask が既にログイン確認済みであることが前提）。
 */

import { listAllTasksByProject, type Db } from "../db/queries";
import { toScheduleTasks } from "../scheduling/adapter";
import { persistPropagateResult } from "../scheduling/persist";
import { aggregateAncestorSummaries } from "../scheduling/propagate";

/**
 * `taskIds` の祖先のうち `type = 'summary'` で生存しているものについて、生存している直接の
 * 子から progress/estimatedHours/actualHours を再集計して書き戻す。
 *
 * 本番での呼び出し元は `app/projects/[id]/gantt/actions.ts` の `undoDateChangesAction`
 * （「元に戻す」）**のみ**。タスクの作成・更新・削除（`lib/tasks/service.ts` /
 * `lib/tasks/deletion.ts`）からは呼ばれていないため、Drawer で子の工数や進捗を変えても
 * 親 summary は再集計されない。これは決定 D-11 に対する未接続であり、Issue #51 の
 * 後半（「タスクはどうやって summary になるのか」）と併せて扱う。
 *
 * 対象の選び方と集計順はドラッグの伝播と同じ関数（`aggregateAncestorSummaries`）に任せる。
 * 件数や階層の深さによらず、読み取りと書き込みは1回ずつで済む。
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
