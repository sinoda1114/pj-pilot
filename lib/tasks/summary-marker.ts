/**
 * 子を持つタスクに `type='summary'` の印を付ける／外す処理（Issue #51）。
 *
 * 親子関係が変わるすべての経路から、この2関数を呼ぶこと。漏れると、集計されない親（決定 D-11）や、
 * カンバンにもダッシュボードにも出ず Gantt でも動かせない「子が0件の summary」が生まれる。
 */

import { eq } from "drizzle-orm";
import { getActiveTask, listActiveChildren, type Db } from "../db/queries";
import { tasks } from "../db/schema";

/**
 * 子を持つようになったタスクに `type='summary'` の印を付ける。
 *
 * `milestone` は書き換えない。決定 D-12 で Phase 1 の UI には出さないが値としては
 * 許容されており、意図して設定された種別を階層操作の副作用で潰さないため。
 */
export async function markAsSummary(db: Db, taskId: string | null): Promise<void> {
  if (!taskId) {
    return;
  }
  const target = await getActiveTask(db, taskId);
  if (!target || target.type !== "task") {
    return;
  }
  await db.update(tasks).set({ type: "summary" }).where(eq(tasks.id, taskId));
}

/**
 * 生存している子が居なくなったサマリーを `task` に戻す。
 *
 * 戻さないと「子が1件も無いのにサマリー」という行が残る。その状態では
 * カンバン・ダッシュボード（`type='task'` で絞る）から消え、Gantt ではドラッグも
 * 拒否され（Issue #50）、再集計も子0件でスキップされるため、利用者からは
 * 手の出しようがなくなる。
 */
export async function unmarkSummaryIfChildless(db: Db, taskId: string | null): Promise<void> {
  if (!taskId) {
    return;
  }
  const target = await getActiveTask(db, taskId);
  if (!target || target.type !== "summary") {
    return;
  }
  const children = await listActiveChildren(db, taskId);
  if (children.length > 0) {
    return;
  }
  await db.update(tasks).set({ type: "task" }).where(eq(tasks.id, taskId));
}
