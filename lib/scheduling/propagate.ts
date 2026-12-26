/**
 * 依存連動（ギャップ維持型）の伝播ロジック。docs/IMPLEMENTATION_PLAN.md §5 を実装する。
 * DB にも React にも依存しない純粋関数群。
 */

import { addDaysToDateOnly } from "../dates/date-only";
import type {
  DateChange,
  Dependency,
  PropagateResult,
  ScheduleTask,
  SkipReason,
  SummaryAggregate,
  TaskChange,
} from "./types";

interface PropagateInput {
  taskId: string;
  deltaDays: number;
  tasks: ScheduleTask[];
  dependencies: Dependency[];
  dependencySyncEnabled: boolean;
  /** Shift ドラッグ等、ドラッグ操作時だけ連動を一時的に切る修飾キー（決定 D-08 の§5.1 手順2）。 */
  bypassSync?: boolean;
}

function shiftDates(dates: DateChange, deltaDays: number): DateChange {
  return {
    startDate: addDaysToDateOnly(dates.startDate, deltaDays),
    endDate: addDaysToDateOnly(dates.endDate, deltaDays),
  };
}

function toDateChange(t: ScheduleTask): DateChange {
  return { startDate: t.startDate, endDate: t.endDate };
}

function propagateToSuccessors(
  startId: string,
  deltaDays: number,
  tasksById: Map<string, ScheduleTask>,
  successorsOf: Map<string, string[]>,
  visited: Set<string>,
): { changedIds: string[]; skipped: { id: string; reason: SkipReason }[] } {
  const changedIds: string[] = [];
  const skipped: { id: string; reason: SkipReason }[] = [];
  const queue = [...(successorsOf.get(startId) ?? [])];

  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) {
      continue;
    }
    visited.add(id);

    const successor = tasksById.get(id);
    if (!successor) {
      continue;
    }

    if (successor.isDeleted) {
      skipped.push({ id, reason: "deleted" });
      continue;
    }
    if (successor.isPinned) {
      skipped.push({ id, reason: "pinned" });
      continue;
    }

    // サマリーは動かさず、そこで枝を打ち切る（Issue #50）。
    //
    // サマリーの日付は子から導出する（決定 D-11）。ここで動かすと、次に子を動かしたときの
    // 再集計で、利用者が触っていない行が元へ戻る。後続だけを動かすと、サマリーの終了より前に
    // 後続が始まり、FS の順序が壊れる。
    //
    // マイルストーンは動かす。子から日付を導出しないため、止めると Gantt から変えられなくなる。
    if (successor.type === "summary") {
      skipped.push({ id, reason: "summary" });
      continue;
    }

    changedIds.push(id);
    queue.push(...(successorsOf.get(id) ?? []));
  }

  return { changedIds, skipped };
}

/**
 * サマリーの進捗・工数を、直接の子から集計する（決定 D-11: 工数は単純合計、進捗は見積工数による
 * 加重平均。見積が無い子は重み 1）。
 */
export function aggregateSummaryValues(
  children: Pick<ScheduleTask, "progress" | "estimatedHours" | "actualHours">[],
): Pick<SummaryAggregate, "progress" | "estimatedHours" | "actualHours"> {
  const estimatedHours = children.reduce((sum, c) => sum + (c.estimatedHours ?? 0), 0);
  const actualHours = children.reduce((sum, c) => sum + (c.actualHours ?? 0), 0);
  const weightedSum = children.reduce((sum, c) => sum + c.progress * (c.estimatedHours ?? 1), 0);
  const totalWeight = children.reduce((sum, c) => sum + (c.estimatedHours ?? 1), 0);
  const progress = totalWeight > 0 ? Math.round(weightedSum / totalWeight) : 0;

  return { progress, estimatedHours, actualHours };
}

function buildSuccessorMap(dependencies: Dependency[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const { predecessorId, successorId } of dependencies) {
    if (!map.has(predecessorId)) {
      map.set(predecessorId, []);
    }
    map.get(predecessorId)!.push(successorId);
  }
  return map;
}

/**
 * タスクの深さ（ルートからの距離）。summary 再計算をボトムアップで処理する順序決めに使う。
 *
 * `parentId` はこのモジュールの外側（アプリ層）で作られる WBS 階層であり、依存グラフの
 * `wouldCreateCycle` のような事前チェックが無い。データ不整合等で循環した親子関係が
 * 渡された場合でもスタックオーバーフローで丸ごとクラッシュしないよう、探索中のノードを
 * 記録して循環を検出したら深さ 0 として打ち切る。
 */
function computeDepths(tasks: ScheduleTask[]): Map<string, number> {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const depths = new Map<string, number>();

  function depthOf(id: string, visiting: Set<string>): number {
    const cached = depths.get(id);
    if (cached !== undefined) {
      return cached;
    }
    if (visiting.has(id)) {
      return 0;
    }
    visiting.add(id);

    const t = byId.get(id);
    const depth = t?.parentId ? depthOf(t.parentId, visiting) + 1 : 0;
    depths.set(id, depth);
    return depth;
  }

  for (const t of tasks) {
    depthOf(t.id, new Set());
  }
  return depths;
}

/** 子に近い祖先から順に再計算する。日付は子の min(start)/max(end)。 */
function recomputeAncestorSummaries(
  changedIds: string[],
  tasksById: Map<string, ScheduleTask>,
  childrenOf: Map<string, string[]>,
  depths: Map<string, number>,
): { dateChanges: TaskChange[]; summaryUpdates: SummaryAggregate[] } {
  const ancestorIds = new Set<string>();
  for (const id of changedIds) {
    const visited = new Set<string>([id]);
    let parentId = tasksById.get(id)?.parentId ?? null;
    // parentId が循環している壊れたデータでも止まるよう、訪問済みで打ち切る。
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      ancestorIds.add(parentId);
      parentId = tasksById.get(parentId)?.parentId ?? null;
    }
  }

  const orderedAncestors = [...ancestorIds].sort(
    (a, b) => (depths.get(b) ?? 0) - (depths.get(a) ?? 0),
  );

  const dateChanges: TaskChange[] = [];
  const summaryUpdates: SummaryAggregate[] = [];

  // 深い祖先から先に再計算することで、孫summaryの最新値を親summaryの集計に使える。
  const latestById = new Map<string, ScheduleTask>();

  for (const id of orderedAncestors) {
    const summary = tasksById.get(id);
    if (!summary) {
      continue;
    }
    // 通常のタスクは子を持っていても書き換えない（Issue #51）。
    if (summary.type !== "summary") {
      continue;
    }
    // ゴミ箱の中のサマリーは書き換えない。
    if (summary.isDeleted) {
      continue;
    }
    const children = (childrenOf.get(id) ?? [])
      .map((childId) => latestById.get(childId) ?? tasksById.get(childId))
      .filter((c): c is ScheduleTask => c !== undefined)
      // `listAllTasksByProject` は削除済みも返すため、集計に混ぜないようここで除く。
      .filter((c) => !c.isDeleted);

    if (children.length === 0) {
      continue;
    }

    const startDate = children.map((c) => c.startDate).reduce((min, d) => (d < min ? d : min));
    const endDate = children.map((c) => c.endDate).reduce((max, d) => (d > max ? d : max));

    const { progress, estimatedHours, actualHours } = aggregateSummaryValues(children);

    const before = toDateChange(summary);
    const after = { startDate, endDate };
    const updated: ScheduleTask = {
      ...summary,
      startDate,
      endDate,
      progress,
      estimatedHours,
      actualHours,
    };
    latestById.set(id, updated);

    if (before.startDate !== after.startDate || before.endDate !== after.endDate) {
      dateChanges.push({ id, before, after });
    }
    summaryUpdates.push({ id, progress, estimatedHours, actualHours });
  }

  return { dateChanges, summaryUpdates };
}

/**
 * 指定したタスクの祖先 summary の進捗と工数を、日付を変えずに集計し直す。
 * 「元に戻す」で使う（日付は保存しておいた値へ戻すので、ここでは求めない）。
 */
export function aggregateAncestorSummaries(
  taskIds: string[],
  tasks: ScheduleTask[],
): SummaryAggregate[] {
  return recomputeAncestorSummaries(
    taskIds,
    new Map(tasks.map((t) => [t.id, t])),
    buildChildrenMap(tasks),
    computeDepths(tasks),
  ).summaryUpdates;
}

function buildChildrenMap(tasks: ScheduleTask[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const t of tasks) {
    if (!t.parentId) {
      continue;
    }
    if (!map.has(t.parentId)) {
      map.set(t.parentId, []);
    }
    map.get(t.parentId)!.push(t.id);
  }
  return map;
}

function runPropagation(input: PropagateInput, selfAfter: DateChange): PropagateResult {
  const { taskId, deltaDays, tasks, dependencies, dependencySyncEnabled, bypassSync } = input;

  const tasksById = new Map(tasks.map((t) => [t.id, t]));
  const target = tasksById.get(taskId);
  if (!target) {
    throw new Error(`task not found: ${taskId}`);
  }

  const changes: TaskChange[] = [{ id: taskId, before: toDateChange(target), after: selfAfter }];

  const shouldPropagate = dependencySyncEnabled && !bypassSync;

  let skipped: { id: string; reason: SkipReason }[] = [];
  const changedIds = [taskId];

  if (shouldPropagate) {
    const successorsOf = buildSuccessorMap(dependencies);
    const visited = new Set<string>([taskId]);
    const result = propagateToSuccessors(taskId, deltaDays, tasksById, successorsOf, visited);
    skipped = result.skipped;

    for (const id of result.changedIds) {
      const t = tasksById.get(id)!;
      const before = toDateChange(t);
      const after = shiftDates(before, deltaDays);
      changes.push({ id, before, after });
      changedIds.push(id);
    }
  }

  const updatedTasksById = new Map(tasksById);
  for (const change of changes) {
    const original = updatedTasksById.get(change.id);
    if (original) {
      updatedTasksById.set(change.id, {
        ...original,
        startDate: change.after.startDate,
        endDate: change.after.endDate,
      });
    }
  }

  const childrenOf = buildChildrenMap(tasks);
  const depths = computeDepths(tasks);
  const { dateChanges: summaryDateChanges, summaryUpdates } = recomputeAncestorSummaries(
    changedIds,
    updatedTasksById,
    childrenOf,
    depths,
  );

  return {
    changes: mergeSummaryDateChanges(changes, summaryDateChanges),
    skipped,
    summaryUpdates,
  };
}

/**
 * サマリーの再計算による日付変更を `changes` へ畳み込む。
 *
 * 依存の後続として動いたタスクが、動いた子を持つサマリーを兼ねることがある。単純に連結すると
 * 同じ id が2件並び、`GanttView` の「元に戻す」が2件目の `before`（シフト後の値）を使うため、
 * 元の日付に戻らない。`before` は最初の値を保ち、`after` だけを再集計の結果で上書きする。
 */
function mergeSummaryDateChanges(
  changes: TaskChange[],
  summaryDateChanges: TaskChange[],
): TaskChange[] {
  const merged = [...changes];
  const indexById = new Map(merged.map((change, index) => [change.id, index]));

  for (const summaryChange of summaryDateChanges) {
    const existingIndex = indexById.get(summaryChange.id);
    const existing = existingIndex === undefined ? undefined : merged[existingIndex];
    if (existingIndex === undefined || existing === undefined) {
      indexById.set(summaryChange.id, merged.length);
      merged.push(summaryChange);
      continue;
    }
    merged[existingIndex] = { ...existing, after: summaryChange.after };
  }

  // 畳み込みの結果 `before === after` になる行も落とさない。`GanttView` は `changes` を使って
  // 楽観更新を確定値に直すため、落とすと画面は動いたまま、DB は元のままになる。
  return merged;
}

export function moveTask(input: PropagateInput): PropagateResult {
  const target = input.tasks.find((t) => t.id === input.taskId);
  if (!target) {
    throw new Error(`task not found: ${input.taskId}`);
  }
  const selfAfter = shiftDates(toDateChange(target), input.deltaDays);
  return runPropagation(input, selfAfter);
}

export function resizeTaskEnd(input: PropagateInput): PropagateResult {
  const target = input.tasks.find((t) => t.id === input.taskId);
  if (!target) {
    throw new Error(`task not found: ${input.taskId}`);
  }
  const selfAfter: DateChange = {
    startDate: target.startDate,
    endDate: addDaysToDateOnly(target.endDate, input.deltaDays),
  };
  return runPropagation(input, selfAfter);
}

/**
 * タスクのバーの左端をリサイズして開始日だけを Δ 日動かす。
 * 伝播の Δ は終了日の変化量（決定 D-01）で、ここでは 0 のため、後続は動かさない。
 */
export function resizeTaskStart(input: PropagateInput): PropagateResult {
  const target = input.tasks.find((t) => t.id === input.taskId);
  if (!target) {
    throw new Error(`task not found: ${input.taskId}`);
  }
  const selfAfter: DateChange = {
    startDate: addDaysToDateOnly(target.startDate, input.deltaDays),
    endDate: target.endDate,
  };
  return runPropagation({ ...input, bypassSync: true }, selfAfter);
}

export function wouldCreateCycle(
  dependencies: Dependency[],
  predecessorId: string,
  successorId: string,
): boolean {
  if (predecessorId === successorId) {
    return true;
  }

  const successorsOf = buildSuccessorMap(dependencies);
  // successorId から辿って predecessorId に戻ってこられるなら、
  // predecessorId → successorId を足した瞬間にサイクルになる。
  const visited = new Set<string>();
  const stack = [successorId];

  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === predecessorId) {
      return true;
    }
    if (visited.has(current)) {
      continue;
    }
    visited.add(current);
    stack.push(...(successorsOf.get(current) ?? []));
  }

  return false;
}
