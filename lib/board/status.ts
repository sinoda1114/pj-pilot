/** ブラウザ側からも使うため、DB のスキーマは型だけを読み込む。値で読むと定義一式が公開 JS に入る。 */

import type { InferSelectModel } from "drizzle-orm";
import type { tasks } from "../db/schema";

type TaskStatus = InferSelectModel<typeof tasks>["status"];

export const BOARD_STATUSES = ["todo", "in_progress", "review", "done"] as const;
export type BoardStatus = (typeof BOARD_STATUSES)[number];

/** `tasks.status` の enum に値が増えたらここがコンパイルエラーになり、列の追加漏れに気付ける。 */
export const BOARD_COLUMN_ORDER: Record<TaskStatus, number> = {
  todo: 0,
  in_progress: 1,
  review: 2,
  done: 3,
};

export function isBoardStatus(value: unknown): value is BoardStatus {
  return typeof value === "string" && (BOARD_STATUSES as readonly string[]).includes(value);
}
