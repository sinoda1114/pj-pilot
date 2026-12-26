"use client";

import { Badge, Button, Group, Progress, Select, Stack, Text } from "@mantine/core";
import { DataTable, type DataTableColumn, type DataTableSortStatus } from "mantine-datatable";
import type { InferSelectModel } from "drizzle-orm";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import type { tasks } from "../../../../lib/db/schema";
import { todayInTimeZone } from "../../../../lib/dates/date-only";
import { buildCsvFileName, toExcelCsv, type CsvColumn } from "../../../../lib/export/csv";
import { downloadCsvFile } from "../../../../lib/export/csv-download";
import { priorityLabel, statusLabel } from "../../../../lib/labels";
import { TaskDrawer } from "../../../../components/tasks/TaskDrawer";

type Task = InferSelectModel<typeof tasks>;
type Priority = Task["priority"];
type Status = Task["status"];

const PRIORITY_VALUES = ["low", "medium", "high", "urgent"] as const;
const STATUS_VALUES = ["todo", "in_progress", "review", "done"] as const;

const STATUS_COLORS: Record<Status, string> = {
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

/** 端末のタイムゾーンによらず、日本時間の日付にする（決定 P2-08）。 */
const CSV_TIME_ZONE = "Asia/Tokyo";

/** 担当者が複数いる場合の区切り。カンマだと CSV の区切りと紛らわしいのでスラッシュにする。 */
const ASSIGNEE_SEPARATOR = " / ";

/**
 * 並び順は下の DataTable の列と一致させること（e2e/csv-export.spec.ts がヘッダー行を比べる）。
 * 進捗は表計算で数値として扱えるよう、`%` を付けない。
 */
function buildTaskCsvColumns(assigneesByTaskId: Record<string, string[]>): CsvColumn<Task>[] {
  return [
    { header: "タイトル", value: (task) => task.title },
    { header: "ステータス", value: (task) => statusLabel(task.status) },
    { header: "優先度", value: (task) => priorityLabel(task.priority) },
    {
      header: "担当者",
      value: (task) => (assigneesByTaskId[task.id] ?? []).join(ASSIGNEE_SEPARATOR),
    },
    { header: "開始日", value: (task) => task.startDate },
    { header: "終了日", value: (task) => task.endDate },
    { header: "進捗", value: (task) => task.progress },
  ];
}

type DrawerState = { mode: "create" } | { mode: "edit"; task: Task };

export interface TasksPageClientProps {
  projectId: string;
  tasks: Task[];
  assigneesByTaskId: Record<string, string[]>;
}

export function TasksPageClient({ projectId, tasks, assigneesByTaskId }: TasksPageClientProps) {
  const router = useRouter();
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [priorityFilter, setPriorityFilter] = useState<string>("all");
  const [sortStatus, setSortStatus] = useState<DataTableSortStatus<Task>>({
    columnAccessor: "startDate",
    direction: "asc",
  });
  const [drawerState, setDrawerState] = useState<DrawerState | null>(null);

  const records = useMemo(() => {
    let rows = tasks;
    if (statusFilter !== "all") {
      rows = rows.filter((task) => task.status === statusFilter);
    }
    if (priorityFilter !== "all") {
      rows = rows.filter((task) => task.priority === priorityFilter);
    }

    const accessor = sortStatus.columnAccessor as keyof Task;
    const sorted = [...rows].sort((a, b) => {
      const aValue = a[accessor];
      const bValue = b[accessor];
      let comparison = 0;
      if (typeof aValue === "number" && typeof bValue === "number") {
        comparison = aValue - bValue;
      } else {
        comparison = String(aValue ?? "").localeCompare(String(bValue ?? ""));
      }
      return sortStatus.direction === "asc" ? comparison : -comparison;
    });

    return sorted;
  }, [tasks, statusFilter, priorityFilter, sortStatus]);

  const columns = useMemo<DataTableColumn<Task>[]>(
    () => [
      {
        accessor: "title",
        title: "タイトル",
        sortable: true,
      },
      {
        accessor: "status",
        title: "ステータス",
        sortable: true,
        render: (task) => (
          <Badge color={STATUS_COLORS[task.status]} variant="light">
            {statusLabel(task.status)}
          </Badge>
        ),
      },
      {
        accessor: "priority",
        title: "優先度",
        sortable: true,
        render: (task) => (
          <Badge color={PRIORITY_COLORS[task.priority]} variant="light">
            {priorityLabel(task.priority)}
          </Badge>
        ),
      },
      {
        accessor: "assignees",
        title: "担当者",
        render: (task) => {
          const userIds = assigneesByTaskId[task.id] ?? [];
          if (userIds.length === 0) {
            return (
              <Text size="sm" c="dimmed">
                未割当
              </Text>
            );
          }
          return (
            <Group gap={4} wrap="wrap">
              {userIds.map((userId) => (
                <Badge key={userId} variant="outline" color="gray">
                  {userId}
                </Badge>
              ))}
            </Group>
          );
        },
      },
      {
        accessor: "startDate",
        title: "開始日",
        sortable: true,
      },
      {
        accessor: "endDate",
        title: "終了日",
        sortable: true,
      },
      {
        accessor: "progress",
        title: "進捗",
        sortable: true,
        render: (task) => (
          <Group gap="xs" wrap="nowrap">
            <Progress value={task.progress} size="sm" w={80} aria-label="進捗" />
            <Text size="sm">{task.progress}%</Text>
          </Group>
        ),
      },
    ],
    [assigneesByTaskId],
  );

  // 詳細を開閉するたびに全行を描き直さないよう、表の要素を使い回す。
  //
  // 列に `width` を指定していないため、狭い画面では見出しが1文字ずつ縦積みになる。
  // `minWidth` は `style` ではなく `styles.table` で `<table>` に付ける。`style` は最外殻の
  // ルート要素に効くので、`ScrollArea` の中だけでなくページ全体が横スクロールしてしまう。
  const table = useMemo(
    () => (
      <DataTable<Task>
        withTableBorder
        borderRadius="sm"
        highlightOnHover
        minHeight={200}
        styles={{ table: { minWidth: 700 } }}
        records={records}
        columns={columns}
        sortStatus={sortStatus}
        onSortStatusChange={setSortStatus}
        onRowClick={({ record }) => setDrawerState({ mode: "edit", task: record })}
        noRecordsText="タスクがありません"
      />
    ),
    [records, columns, sortStatus],
  );

  /**
   * 「いま画面に見えている行」（フィルター・ソート適用後の `records`）をそのまま出す。
   * 全件を出さないのは、絞り込んだ結果を共有・報告に使うのが自然な流れのため。
   * Excel で開かれる前提なので BOM を付ける（無いと日本語が文字化けする）。
   */
  function handleDownloadCsv() {
    const csv = toExcelCsv(records, buildTaskCsvColumns(assigneesByTaskId));
    const fileName = buildCsvFileName("tasks", todayInTimeZone(CSV_TIME_ZONE));
    downloadCsvFile(fileName, csv);
  }

  function handleDrawerClose() {
    setDrawerState(null);
  }

  function handleSaved() {
    setDrawerState(null);
    router.refresh();
  }

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-end">
        <Group>
          <Select
            label="ステータス"
            data={[
              { value: "all", label: "すべて" },
              ...STATUS_VALUES.map((value) => ({ value, label: statusLabel(value) })),
            ]}
            value={statusFilter}
            onChange={(value) => setStatusFilter(value ?? "all")}
            allowDeselect={false}
            w={180}
          />
          <Select
            label="優先度"
            data={[
              { value: "all", label: "すべて" },
              ...PRIORITY_VALUES.map((value) => ({ value, label: priorityLabel(value) })),
            ]}
            value={priorityFilter}
            onChange={(value) => setPriorityFilter(value ?? "all")}
            allowDeselect={false}
            w={180}
          />
        </Group>
        <Group>
          <Button
            variant="default"
            onClick={handleDownloadCsv}
            disabled={records.length === 0}
            data-testid="tasks-csv-download"
          >
            CSVダウンロード
          </Button>
          <Button onClick={() => setDrawerState({ mode: "create" })}>新規タスク作成</Button>
        </Group>
      </Group>

      {table}

      <TaskDrawer
        key={drawerState?.mode === "edit" ? drawerState.task.id : (drawerState?.mode ?? "closed")}
        opened={drawerState !== null}
        mode={drawerState?.mode ?? "create"}
        projectId={projectId}
        task={drawerState?.mode === "edit" ? drawerState.task : null}
        initialAssignees={
          drawerState?.mode === "edit" ? (assigneesByTaskId[drawerState.task.id] ?? []) : []
        }
        onClose={handleDrawerClose}
        onSaved={handleSaved}
      />
    </Stack>
  );
}
