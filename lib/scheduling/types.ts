export type TaskType = "task" | "summary" | "milestone";

export interface ScheduleTask {
  id: string;
  parentId: string | null;
  type: TaskType;
  startDate: string; // date-only 'YYYY-MM-DD'
  endDate: string; // date-only 'YYYY-MM-DD'
  progress: number; // 0-100
  estimatedHours: number | null;
  actualHours: number | null;
  isPinned: boolean;
  isDeleted: boolean;
}

export interface Dependency {
  predecessorId: string;
  successorId: string;
}

export interface DateChange {
  startDate: string;
  endDate: string;
}

export interface TaskChange {
  id: string;
  before: DateChange;
  after: DateChange;
}

export type SkipReason = "pinned" | "deleted" | "summary";

export interface SkippedTask {
  id: string;
  reason: SkipReason;
}

export interface SummaryAggregate {
  id: string;
  progress: number;
  estimatedHours: number;
  actualHours: number;
}

export interface PropagateResult {
  /** T 自身を含む、日付が変わったすべてのタスク（サマリーの日付再計算結果も含む）。 */
  changes: TaskChange[];
  skipped: SkippedTask[];
  summaryUpdates: SummaryAggregate[];
}
