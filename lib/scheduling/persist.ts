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
 * 呼び出し元も削除済みを除いているが、最後の1枚として生存しているタスクに限る（§4.4(c)）。
 * ここを外すと、呼び出し元の漏れでゴミ箱の中の行が書き換わる。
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
