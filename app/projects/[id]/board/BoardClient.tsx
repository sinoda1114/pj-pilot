"use client";

/**
 * 並び替えと絞り込みは `lib/board/` の純粋関数を使い、ここでは再実装しない。
 * サーバー側（`lib/board/service.ts`）と同じ関数を通すことで、楽観更新の結果と
 * サーバーの確定結果がずれないようにする。
 */

import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS, getEventCoordinates } from "@dnd-kit/utilities";
import {
  Badge,
  Button,
  Card,
  Group,
  MultiSelect,
  Paper,
  Progress,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import type { InferSelectModel } from "drizzle-orm";
import { useRouter } from "next/navigation";
import { memo, useMemo, useRef, useState } from "react";
import { TaskDrawer } from "../../../../components/tasks/TaskDrawer";
import {
  UNASSIGNED_ASSIGNEE,
  filterBoardTasks,
  isBoardFilterActive,
  listAssigneeOptions,
  type BoardFilterCriteria,
} from "../../../../lib/board/filter";
import { callAction } from "../../../../lib/actions/call";
import { moveAcrossColumns, reorderWithinColumn } from "../../../../lib/board/order";
import { BOARD_COLUMN_ORDER, BOARD_STATUSES, type BoardStatus } from "../../../../lib/board/status";
import type { tasks } from "../../../../lib/db/schema";
import { priorityLabel, statusLabel } from "../../../../lib/labels";
import { moveTaskOnBoardAction } from "./actions";

type Task = InferSelectModel<typeof tasks>;
type Priority = Task["priority"];

const STATUS_COLORS: Record<BoardStatus, string> = {
  todo: "gray",
  in_progress: "blue",
  review: "yellow",
  done: "green",
};

const PRIORITY_COLORS: Record<Priority, string> = {
  low: "gray",
  medium: "blue",
  high: "orange",
  urgent: "red",
};

const PRIORITY_VALUES = ["low", "medium", "high", "urgent"] as const satisfies readonly Priority[];

/** 担当者がいないカードに毎回同じ配列を渡し、`TaskCardBody` の描き直しを避ける。 */
const NO_ASSIGNEES: string[] = [];

/** 列の最小幅。4列が入りきらない画面幅では、この幅を保ったまま横スクロールさせる。 */
const COLUMN_WIDTH = 280;

export interface BoardClientProps {
  projectId: string;
  tasks: Task[];
  assigneesByTaskId: Record<string, string[]>;
}

export function BoardClient({
  projectId,
  tasks: initialTasks,
  assigneesByTaskId,
}: BoardClientProps) {
  const router = useRouter();
  const [tasks, setTasks] = useState<Task[]>(initialTasks);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [editingTask, setEditingTask] = useState<Task | null>(null);

  // `router.refresh()` で届く新しい `initialTasks` にローカル state を追随させる。
  // しないと、Drawer で変えたタイトルなどが古いまま残る。
  // useEffect ではなく描画中に調整するのは、古い内容が一度描画されてちらつくのを避けるため。
  //
  // 確定待ちの移動がある間は同期しない。前の移動の refresh が後の移動の確定より先に届くと、
  // 楽観更新が移動前の状態で上書きされ、カードが一瞬戻る。
  const [pendingMoveCount, setPendingMoveCount] = useState(0);
  // 移動を重ねると「直前の並び」は未保存の並びになるため、巻き戻し先を別に持つ。
  const savedTasksRef = useRef<Task[]>(initialTasks);
  const [syncedTasks, setSyncedTasks] = useState<Task[]>(initialTasks);
  if (pendingMoveCount === 0 && syncedTasks !== initialTasks) {
    setSyncedTasks(initialTasks);
    setTasks(initialTasks);
  }

  const sensors = useSensors(
    useSensor(MouseSensor, {
      // クリック（カードを開く操作）とドラッグを区別する。この距離を超えて初めて
      // ドラッグ開始とみなす。0 のままだと Drawer が開けなくなる。
      activationConstraint: { distance: 5 },
    }),
    useSensor(TouchSensor, {
      // すぐに動かした指はスクロールとして扱い、長押しだけをドラッグにする。
      activationConstraint: { delay: 200, tolerance: 8 },
    }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const [priorityFilter, setPriorityFilter] = useState<string[]>([]);
  const [assigneeFilter, setAssigneeFilter] = useState<string[]>([]);

  const tasksById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);

  /**
   * 絞り込みの影響を受けない「その列の全タスク」の id。D&D の位置はここから求める
   * （`handleDragEnd` のコメント参照）。
   */
  const columns = useMemo(() => {
    const result = {} as Record<BoardStatus, string[]>;
    for (const status of BOARD_STATUSES) {
      result[status] = tasks.filter((task) => task.status === status).map((task) => task.id);
    }
    return result;
  }, [tasks]);

  const criteria = useMemo<BoardFilterCriteria>(
    () => ({ priorities: priorityFilter, assignees: assigneeFilter }),
    [priorityFilter, assigneeFilter],
  );
  const filtering = isBoardFilterActive(criteria);

  const visibleTasks = useMemo(
    () => filterBoardTasks(tasks, criteria, assigneesByTaskId),
    [tasks, criteria, assigneesByTaskId],
  );

  /** 絞り込み後の id。描画と件数バッジだけに使い、D&D の位置計算には使わない。 */
  const visibleColumns = useMemo(() => {
    const visibleIds = new Set(visibleTasks.map((task) => task.id));
    const result = {} as Record<BoardStatus, string[]>;
    for (const status of BOARD_STATUSES) {
      result[status] = columns[status].filter((id) => visibleIds.has(id));
    }
    return result;
  }, [columns, visibleTasks]);

  const assigneeOptions = useMemo(
    () => [
      { value: UNASSIGNED_ASSIGNEE, label: "担当者なし" },
      ...listAssigneeOptions(tasks, assigneesByTaskId).map((userId) => ({
        value: userId,
        label: userId,
      })),
    ],
    [tasks, assigneesByTaskId],
  );

  function clearFilters() {
    setPriorityFilter([]);
    setAssigneeFilter([]);
  }

  function resolveTargetColumn(overId: string): BoardStatus | null {
    if ((BOARD_STATUSES as readonly string[]).includes(overId)) {
      return overId as BoardStatus;
    }
    return tasksById.get(overId)?.status ?? null;
  }

  function applyColumnOrder(
    current: Task[],
    updates: { status: BoardStatus; ids: string[] }[],
  ): Task[] {
    const patched = new Map<string, Task>();
    for (const { status, ids } of updates) {
      ids.forEach((id, index) => {
        const task = current.find((row) => row.id === id);
        if (task) {
          patched.set(id, { ...task, status, boardOrder: index });
        }
      });
    }
    return current
      .map((task) => patched.get(task.id) ?? task)
      .sort(
        (a, b) =>
          BOARD_COLUMN_ORDER[a.status] - BOARD_COLUMN_ORDER[b.status] ||
          a.boardOrder - b.boardOrder ||
          a.id.localeCompare(b.id),
      );
  }

  async function handleDragEnd(event: DragEndEvent) {
    setActiveTaskId(null);

    const { active, over } = event;
    if (!over) {
      return;
    }

    const taskId = String(active.id);
    const task = tasksById.get(taskId);
    const toStatus = resolveTargetColumn(String(over.id));
    if (!task || !toStatus) {
      return;
    }

    const fromStatus = task.status as BoardStatus;
    const overId = String(over.id);
    // 列そのものか、別の列のカードより下の余白に落ちた場合は末尾へ、カードの上に
    // 落ちた場合はそのカードの位置へ。余白でも `over` は最も近いカードになるため、
    // ポインターの位置で見分ける（キーボードでは常にカードの位置へ入れる）。
    //
    // **絞り込み中でも必ず `columns`（絞り込み前の全件）から index を取ること。**
    // `visibleColumns`（見た目の並び）から取ると、隠れているカードの分だけ位置が
    // 詰まった index になり、サーバーには「絞り込みを解除したときの位置」として
    // 別の場所が保存されてしまう。
    //
    // ドロップ先 `overId` は必ず「表示中のカードの id」か「列の id」のどちらかで、
    // 表示中のカードは当然その列の全件にも含まれる。したがって
    // `columns[toStatus].indexOf(overId)` は常に見つかり、しかもそれは
    // 「掴んだカードを、そのカードが今いる絶対位置へ置く」という意図どおりの値になる。
    const { initial, translated } = active.rect.current;
    const grabbedAt = getEventCoordinates(event.activatorEvent);
    const pointerY =
      initial && translated && grabbedAt ? grabbedAt.y - initial.top + translated.top : null;
    const droppedBelowCards =
      fromStatus !== toStatus &&
      visibleColumns[toStatus].at(-1) === overId &&
      pointerY !== null &&
      pointerY > over.rect.bottom;
    const toIndex =
      droppedBelowCards || (BOARD_STATUSES as readonly string[]).includes(overId)
        ? columns[toStatus].length
        : columns[toStatus].indexOf(overId);

    if (pendingMoveCount === 0) {
      savedTasksRef.current = tasks;
    }
    let optimistic: Task[];

    if (fromStatus === toStatus) {
      const after = reorderWithinColumn(columns[fromStatus], taskId, toIndex);
      if (after.join() === columns[fromStatus].join()) {
        return;
      }
      optimistic = applyColumnOrder(tasks, [{ status: fromStatus, ids: after }]);
    } else {
      const { from, to } = moveAcrossColumns(
        columns[fromStatus],
        columns[toStatus],
        taskId,
        toIndex,
      );
      optimistic = applyColumnOrder(tasks, [
        { status: fromStatus, ids: from },
        { status: toStatus, ids: to },
      ]);
    }

    setTasks(optimistic);

    // サーバーへ渡す位置。`optimistic` は絞り込みを通していない全件なので、
    // ここで求まる index も「その列の全タスクの中での位置」になる。
    const normalizedIndex = optimistic
      .filter((row) => row.status === toStatus)
      .findIndex((row) => row.id === taskId);

    // 確定待ちの間は props との同期を止める（上の pendingMoveCount のコメント参照）。
    // finally で必ず戻すこと。戻し忘れると props の変更が二度と反映されなくなる。
    setPendingMoveCount((count) => count + 1);
    try {
      const result = await callAction(() =>
        moveTaskOnBoardAction(projectId, taskId, toStatus, normalizedIndex),
      );

      if (!result.ok) {
        setTasks(savedTasksRef.current);
        notifications.show({
          color: "red",
          title: "移動できませんでした",
          message: result.message,
        });
        return;
      }

      savedTasksRef.current = optimistic;
      router.refresh();
    } finally {
      setPendingMoveCount((count) => count - 1);
    }
  }

  const activeTask = activeTaskId ? tasksById.get(activeTaskId) : null;

  return (
    <Stack gap="md">
      <Group align="flex-end" gap="md" wrap="wrap">
        {/*
          `placeholder` を選択が無いときだけに絞っているのは、Mantine の MultiSelect が
          選択済みの Pill があっても placeholder を出し続け、「すべて」と選択中の値が
          並んで見えてしまうため。
        */}
        {/*
          どちらの MultiSelect にも `searchable` を付ける。付けないと、値を選んだ時点で入力欄の幅が
          0 になり、2つ目を選ぶために開き直せなくなる。

          `data-testid` は外側の div に付ける。Mantine は内側の input へ転送し、`getByLabel` は
          展開後の listbox にも一致するため、どちらも E2E の掴み手として不安定。
        */}
        <div data-testid="board-filter-priority">
          <MultiSelect
            label="優先度"
            placeholder={priorityFilter.length === 0 ? "すべて" : undefined}
            data={PRIORITY_VALUES.map((value) => ({ value, label: priorityLabel(value) }))}
            value={priorityFilter}
            onChange={setPriorityFilter}
            clearable
            searchable
            w={240}
            nothingFoundMessage="該当する優先度がありません"
          />
        </div>
        <div data-testid="board-filter-assignee">
          <MultiSelect
            label="担当者"
            placeholder={assigneeFilter.length === 0 ? "すべて" : undefined}
            data={assigneeOptions}
            value={assigneeFilter}
            onChange={setAssigneeFilter}
            clearable
            searchable
            w={240}
            nothingFoundMessage="該当する担当者がいません"
          />
        </div>

        {/*
          絞り込み中であることを必ず画面に出す。出していないと、条件を掛けたことを
          忘れたときに「タスクが消えた」と誤解される。
        */}
        {filtering ? (
          <Group gap="xs" data-testid="board-filter-status">
            <Text size="sm" c="dimmed">
              絞り込み中: 全{tasks.length}件中{visibleTasks.length}件
            </Text>
            <Button variant="subtle" size="compact-sm" onClick={clearFilters}>
              絞り込みを解除
            </Button>
          </Group>
        ) : null}
      </Group>

      <DndContext
        // 明示的な id を渡す。省略すると内部の useId 由来の識別子が SSR と
        // クライアントでずれ、ハイドレーション警告の原因になる。
        id="project-board"
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={(event: DragStartEvent) => setActiveTaskId(String(event.active.id))}
        onDragCancel={() => setActiveTaskId(null)}
        onDragEnd={handleDragEnd}
      >
        <Group align="flex-start" gap="md" wrap="nowrap" style={{ overflowX: "auto" }}>
          {BOARD_STATUSES.map((status) => (
            <BoardColumn
              key={status}
              status={status}
              // 描画も件数バッジも絞り込み後。絞り込んでいるのに全件数が出ていると
              // 「バッジの数だけカードが無い」という誤解のもとになる。
              taskIds={visibleColumns[status]}
              tasksById={tasksById}
              assigneesByTaskId={assigneesByTaskId}
              filtering={filtering}
              onCardClick={setEditingTask}
            />
          ))}
        </Group>

        <DragOverlay>
          {activeTask ? (
            <TaskCardBody
              task={activeTask}
              assignees={assigneesByTaskId[activeTask.id] ?? NO_ASSIGNEES}
              dragging
            />
          ) : null}
        </DragOverlay>
      </DndContext>

      <TaskDrawer
        key={editingTask?.id ?? "closed"}
        opened={editingTask !== null}
        mode="edit"
        projectId={projectId}
        task={editingTask}
        initialAssignees={editingTask ? (assigneesByTaskId[editingTask.id] ?? []) : []}
        onClose={() => setEditingTask(null)}
        onSaved={() => {
          setEditingTask(null);
          router.refresh();
        }}
      />
    </Stack>
  );
}

function BoardColumn({
  status,
  taskIds,
  tasksById,
  assigneesByTaskId,
  filtering,
  onCardClick,
}: {
  status: BoardStatus;
  taskIds: string[];
  tasksById: Map<string, Task>;
  assigneesByTaskId: Record<string, string[]>;
  filtering: boolean;
  onCardClick: (task: Task) => void;
}) {
  // 列そのものを droppable にする。SortableContext は items が空だとドロップ判定を
  // 持たないため、これが無いと「空の列へは移動できない」という不具合になる。
  const { setNodeRef, isOver } = useDroppable({ id: status });

  return (
    <Paper
      ref={setNodeRef}
      withBorder
      p="sm"
      data-testid={`board-column-${status}`}
      style={{
        width: COLUMN_WIDTH,
        minWidth: COLUMN_WIDTH,
        alignSelf: "stretch",
        backgroundColor: isOver ? "var(--mantine-color-default-hover)" : undefined,
      }}
    >
      <Group justify="space-between" mb="sm">
        <Title order={4} size="h6">
          {statusLabel(status)}
        </Title>
        <Badge color={STATUS_COLORS[status]} variant="light" data-testid={`board-count-${status}`}>
          {taskIds.length}
        </Badge>
      </Group>

      <SortableContext items={taskIds} strategy={verticalListSortingStrategy}>
        <Stack gap="xs" mih={80}>
          {taskIds.length === 0 ? (
            <Text size="sm" c="dimmed">
              {filtering ? "条件に一致するタスクがありません" : "タスクがありません"}
            </Text>
          ) : (
            taskIds.map((id) => {
              const task = tasksById.get(id);
              return task ? (
                <SortableTaskCard
                  key={id}
                  task={task}
                  assignees={assigneesByTaskId[id] ?? NO_ASSIGNEES}
                  onClick={() => onCardClick(task)}
                />
              ) : null;
            })
          )}
        </Stack>
      </SortableContext>
    </Paper>
  );
}

function SortableTaskCard({
  task,
  assignees,
  onClick,
}: {
  task: Task;
  assignees: string[];
  onClick: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
  });

  return (
    <div
      ref={setNodeRef}
      // testid は**この外側の要素**に付ける。dnd-kit の `attributes`（role/tabIndex）と
      // `listeners`（キーボード・ポインタ）が付いているのはここなので、内側の Card に
      // 付けると focus してもキーボード操作がドラッグとして認識されない
      // （E2E がキーボード D&D で駆動するため、ここを取り違えると全く動かない）。
      data-testid="board-card"
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
        // 長押しでドラッグを始めるため、文字の選択と iOS のメニューを出さない。
        userSelect: "none",
        WebkitTouchCallout: "none",
      }}
      {...attributes}
      {...listeners}
      onClick={onClick}
    >
      <TaskCardBody task={task} assignees={assignees} />
    </div>
  );
}

/** ドラッグ中は全カードの `useSortable` が何度も更新されるため、中身の描き直しを省く。 */
const TaskCardBody = memo(function TaskCardBody({
  task,
  assignees,
  dragging = false,
}: {
  task: Task;
  assignees: string[];
  dragging?: boolean;
}) {
  return (
    <Card withBorder padding="sm" shadow={dragging ? "md" : undefined}>
      <Stack gap={6}>
        <Text size="sm" fw={600} lineClamp={2}>
          {task.isPinned ? "📌 " : ""}
          {task.title}
        </Text>

        <Group gap="xs">
          <Badge size="sm" color={PRIORITY_COLORS[task.priority]} variant="light">
            {priorityLabel(task.priority)}
          </Badge>
          <Text size="xs" c="dimmed">
            {task.startDate} 〜 {task.endDate}
          </Text>
        </Group>

        <Progress value={task.progress} size="sm" aria-label={`進捗 ${task.progress}%`} />

        {assignees.length > 0 ? (
          <Text size="xs" c="dimmed" lineClamp={1}>
            {assignees.join(", ")}
          </Text>
        ) : null}
      </Stack>
    </Card>
  );
});
