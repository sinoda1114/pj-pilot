/**
 * `propagate.ts`（`moveTask`/`resizeTaskEnd`）が返す `PropagateResult` を
 * DBへ書き込む。伝播ロジック自体はDB非依存の純粋関数のため、書き込みは
 * この層に分離する。
 */

import { and, isNull, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/queries";
import { tasks } from "../db/schema";
import type { PropagateResult } from "./types";

/**
 * `rows` を1つのパラメータで渡し、id が一致する行をまとめて更新するための材料。
 * 件数によらず UPDATE は1文で済む。DB が遠いほど往復の回数が効くため。
 */
function jsonRows<T extends { id: string }>(rows: T[]) {
  return {
    from: sql`json_each(${JSON.stringify(rows)}) as "row"`,
    matches: sql`${tasks.id} = "row"."value" ->> 'id'`,
    column: (key: Exclude<keyof T, "id"> & string): SQL =>
      sql`"row"."value" ->> ${sql.raw(`'${key}'`)}`,
  };
}

/**
 * 書き込みは常に「生存しているタスク」に限る。
 *
 * 呼び出し元（`runPropagation` の `target.deletedAt` チェック、`propagateToSuccessors`
 * の deleted スキップ、`undoDateChangesAction` の削除済み除外）が既に塞いでいるが、
 * §4.4(c) の多層防御としてはここが最後の1枚。実際、祖先サマリーの再集計に
 * 生存チェックが無かったときは、この UPDATE を通ってゴミ箱の中の行の日付が
 * 書き換わっていた（監査で実測）。
 */
export async function persistPropagateResult(db: Db, result: PropagateResult): Promise<void> {
  await db.transaction(async (tx) => {
    if (result.changes.length > 0) {
      const rows = jsonRows(result.changes.map(({ id, after }) => ({ id, ...after })));
      await tx
        .update(tasks)
        .set({ startDate: rows.column("startDate"), endDate: rows.column("endDate") })
        .from(rows.from)
        .where(and(rows.matches, isNull(tasks.deletedAt)));
    }

    if (result.summaryUpdates.length > 0) {
      const rows = jsonRows(result.summaryUpdates);
      await tx
        .update(tasks)
        .set({
          progress: rows.column("progress"),
          estimatedHours: rows.column("estimatedHours"),
          actualHours: rows.column("actualHours"),
        })
        .from(rows.from)
        .where(and(rows.matches, isNull(tasks.deletedAt)));
    }
  });
}
