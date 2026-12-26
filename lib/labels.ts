/**
 * 表示ラベル層（決定 D-17〜D-19）。DB は英字の enum 値だけを持ち、日本語はここに集約する。
 * 画面に DB 値を直接出さない。
 */

import type { InferSelectModel } from "drizzle-orm";
import type { projectMembers, tasks } from "./db/schema";

type Priority = InferSelectModel<typeof tasks>["priority"];
type Status = InferSelectModel<typeof tasks>["status"];
type TaskType = InferSelectModel<typeof tasks>["type"];
type ProjectRole = InferSelectModel<typeof projectMembers>["role"];

const PRIORITY_LABELS: Record<Priority, string> = {
  low: "低",
  medium: "中",
  high: "高",
  urgent: "緊急",
};

const STATUS_LABELS: Record<Status, string> = {
  todo: "未着手",
  in_progress: "対応中",
  review: "確認中",
  done: "完了",
};

const TASK_TYPE_LABELS: Record<TaskType, string> = {
  task: "タスク",
  summary: "サマリー",
  milestone: "マイルストーン",
};

const PROJECT_ROLE_LABELS: Record<ProjectRole, string> = {
  owner: "オーナー",
  member: "メンバー",
};

export function priorityLabel(value: Priority): string {
  return PRIORITY_LABELS[value];
}

export function statusLabel(value: Status): string {
  return STATUS_LABELS[value];
}

export function taskTypeLabel(value: TaskType): string {
  return TASK_TYPE_LABELS[value];
}

export function projectRoleLabel(value: ProjectRole): string {
  return PROJECT_ROLE_LABELS[value];
}
