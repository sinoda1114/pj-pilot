/**
 * DB ↔ SVAR Gantt のデータ変換層。
 *
 * - SVAR の `end` は終了日を含まない。DB の `end_date` は終了日を含む（§3.2）ため、
 *   DB→SVAR では +1日、SVAR→DB では -1日する。`start === end` は長さ 0 になる。
 * - SVAR は `Date` をローカルタイムゾーンの日付として解釈する。`new Date("YYYY-MM-DD")`
 *   （UTC 解釈）で組み立てると、UTC より西では前日に描画されるため、
 *   `new Date(year, month - 1, day)` で組み立てる。
 * - `parent` の未指定（ルート）は `0` で表す（タスク ID は cuid2 なので衝突しない）。
 */

import { addDaysToDateOnly } from "../dates/date-only";

export type GanttTaskType = "task" | "summary" | "milestone";

export interface DbTaskLike {
  id: string;
  parentId: string | null;
  title: string;
  /** 'YYYY-MM-DD'。終了日を含む方式（§3.2）。 */
  startDate: string;
  endDate: string;
  progress: number;
  type: GanttTaskType;
  isPinned: boolean;
}

export interface DbDependencyLike {
  id: string;
  predecessorId: string;
  successorId: string;
}

export interface GanttTaskInput {
  id: string;
  parent: string | number;
  text: string;
  start: Date;
  end: Date;
  progress: number;
  type: GanttTaskType;
  isPinned: boolean;
}

export interface GanttLinkInput {
  id: string;
  source: string;
  target: string;
  type: "e2s";
}

/** SVAR がルート扱いする sentinel（dhtmlx/svar 系ツリーの慣例）。 */
const GANTT_ROOT_PARENT = 0;

export function toGanttTasks(tasks: DbTaskLike[]): GanttTaskInput[] {
  return tasks.map((task) => ({
    id: task.id,
    parent: task.parentId ?? GANTT_ROOT_PARENT,
    text: task.title,
    start: toGanttStartDate(task.startDate),
    end: toGanttEndDate(task.endDate),
    progress: task.progress,
    type: task.type,
    isPinned: task.isPinned,
  }));
}

export function toGanttStartDate(dateOnly: string): Date {
  return dateOnlyToLocalDate(dateOnly);
}

/**
 * DB の `end_date`（'YYYY-MM-DD'、終了日を含む）を SVAR Gantt の `Date`
 * （排他）へ変換する。
 */
export function toGanttEndDate(dateOnly: string): Date {
  return dateOnlyToLocalDate(addDaysToDateOnly(dateOnly, 1));
}

/** DB の依存関係一覧を SVAR Gantt が受け取れる形へ変換する（初版は FS 固定＝"e2s"）。 */
export function toGanttLinks(dependencies: DbDependencyLike[]): GanttLinkInput[] {
  return dependencies.map((dep) => ({
    id: dep.id,
    source: dep.predecessorId,
    target: dep.successorId,
    type: "e2s",
  }));
}

export function fromGanttStartDate(start: Date): string {
  return localDateToDateOnly(start);
}

/**
 * SVAR Gantt から受け取った終了日（`Date`、排他）を DB の `end_date`
 * （'YYYY-MM-DD'、終了日を含む）へ戻す。
 */
export function fromGanttEndDate(end: Date): string {
  return addDaysToDateOnly(localDateToDateOnly(end), -1);
}

function dateOnlyToLocalDate(dateOnly: string): Date {
  const parts = dateOnly.split("-").map(Number);
  const [year, month, day] = [parts[0]!, parts[1]!, parts[2]!];
  return new Date(year, month - 1, day);
}

function localDateToDateOnly(date: Date): string {
  // 年もゼロ埋めする（`lib/dates/date-only.ts` の `toDateOnly` と同じ理由）。
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
