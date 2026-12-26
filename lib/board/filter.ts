/**
 * カンバンの絞り込みの純粋関数。DB も React も触らない。
 *
 * - 条件が空（未指定 or 空配列）なら絞り込まない。
 * - 種類の異なる条件どうしは AND、同じ条件の中の複数値は OR。
 */

/**
 * 「担当者なし」を表す番兵値。担当者が未設定のタスクを探せると実用的なため、
 * 担当者の選択肢に混ぜて渡せるようにしている。
 *
 * 担当者は自由入力なので、入力できる文字列だと同じ名前の担当者と衝突する。
 * 保存時に前後の空白を取り除くため、空白で始まる値は担当者として保存されない。
 */
export const UNASSIGNED_ASSIGNEE = " unassigned";

export interface BoardFilterCriteria {
  priorities?: readonly string[];
  /** 残したい担当者の userId。`UNASSIGNED_ASSIGNEE` を含めると未割り当ても残す。同士は OR。 */
  assignees?: readonly string[];
}

export interface FilterableTask {
  readonly id: string;
  readonly priority: string;
}

export type AssigneesByTaskId = Readonly<Record<string, readonly string[]>>;

export function isBoardFilterActive(criteria: BoardFilterCriteria): boolean {
  return (criteria.priorities?.length ?? 0) > 0 || (criteria.assignees?.length ?? 0) > 0;
}

/**
 * 条件に一致するタスクだけを、**元の並び順のまま**返す。
 *
 * - 条件が空なら全件返す（絞り込まない）。
 * - 引数の配列は変更しない。常に新しい配列を返すので、呼び出し元の state を
 *   そのまま渡してよい。
 * - `assigneesByTaskId` に存在しない id は「担当者なし」として扱う。
 */
export function filterBoardTasks<T extends FilterableTask>(
  tasks: readonly T[],
  criteria: BoardFilterCriteria = {},
  assigneesByTaskId: AssigneesByTaskId = {},
): T[] {
  const priorities = criteria.priorities ?? [];
  const assignees = criteria.assignees ?? [];

  if (priorities.length === 0 && assignees.length === 0) {
    return [...tasks];
  }

  const prioritySet = new Set(priorities);
  const assigneeSet = new Set(assignees);
  // 番兵値は「未割り当てを残すか」のフラグに変換し、userId の集合からは取り除く。
  // 取り除かないと、万一 userId として同じ文字列が来たときに二重の意味を持ってしまう。
  const includeUnassigned = assigneeSet.delete(UNASSIGNED_ASSIGNEE);

  return tasks.filter((task) => {
    if (prioritySet.size > 0 && !prioritySet.has(task.priority)) {
      return false;
    }

    if (assignees.length === 0) {
      return true;
    }

    const assigned = assigneesByTaskId[task.id] ?? [];
    if (includeUnassigned && assigned.length === 0) {
      return true;
    }
    return assigned.some((userId) => assigneeSet.has(userId));
  });
}

/**
 * 渡されたタスクに実際に割り当てられている担当者の userId を、重複なく昇順で返す。
 *
 * 担当者の選択肢は「そのプロジェクトのタスクに実際に割り当てられている担当者」から
 * 作る。選んでも必ず0件になる選択肢を並べないため。
 */
export function listAssigneeOptions(
  tasks: readonly FilterableTask[],
  assigneesByTaskId: AssigneesByTaskId = {},
): string[] {
  const userIds = new Set<string>();
  for (const task of tasks) {
    for (const userId of assigneesByTaskId[task.id] ?? []) {
      userIds.add(userId);
    }
  }
  return [...userIds].sort((a, b) => a.localeCompare(b));
}
