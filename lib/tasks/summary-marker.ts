/**
 * 子を持つタスクに `type='summary'` の印を付ける／外す処理（Issue #51）。
 *
 * 親子関係が変わるすべての経路から、ここの関数を呼ぶこと。漏れると、集計されない親（決定 D-11）や、
 * カンバンにもダッシュボードにも出ず Gantt でも動かせない「子が0件の summary」が生まれる。
 */

import { and, eq, inArray, isNull, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { Db } from "../db/queries";
import { tasks } from "../db/schema";

/**
 * 子を持つようになったタスクに `type='summary'` の印を付ける。
 *
 * `milestone` は書き換えない。決定 D-12 で Phase 1 の UI には出さないが値としては
 * 許容されており、意図して設定された種別を階層操作の副作用で潰さないため。
 */
export async function markAsSummary(db: Db, taskId: string | null): Promise<void> {
  if (taskId) {
    await markAllAsSummary(db, [taskId]);
  }
}

export async function markAllAsSummary(db: Db, taskIds: string[]): Promise<void> {
  await db
    .update(tasks)
    .set({ type: "summary" })
    .where(and(inArray(tasks.id, taskIds), eq(tasks.type, "task"), isNull(tasks.deletedAt)));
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
  if (taskId) {
    await unmarkChildlessSummaries(db, [taskId]);
  }
}

export async function unmarkChildlessSummaries(db: Db, taskIds: string[]): Promise<void> {
  const child = alias(tasks, "child");
  await db
    .update(tasks)
    .set({ type: "task" })
    .where(
      and(
        inArray(tasks.id, taskIds),
        eq(tasks.type, "summary"),
        isNull(tasks.deletedAt),
        notExists(
          db
            .select({ id: child.id })
            .from(child)
            .where(and(eq(child.parentId, tasks.id), isNull(child.deletedAt))),
        ),
      ),
    );
}
