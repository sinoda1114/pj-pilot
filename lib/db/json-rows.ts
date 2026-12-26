import { sql, type SQL } from "drizzle-orm";
import { tasks } from "./schema";

/**
 * `rows` を1つのパラメータで渡し、id が一致する行をまとめて更新するための材料。
 * 件数によらず UPDATE は1文で済む。DB が遠いほど往復の回数が効くため。
 */
export function jsonRows<T extends { id: string }>(rows: T[]) {
  return {
    from: sql`json_each(${JSON.stringify(rows)}) as "row"`,
    matches: sql`${tasks.id} = "row"."value" ->> 'id'`,
    column: (key: Exclude<keyof T, "id"> & string): SQL =>
      sql`"row"."value" ->> ${sql.raw(`'${key}'`)}`,
  };
}
