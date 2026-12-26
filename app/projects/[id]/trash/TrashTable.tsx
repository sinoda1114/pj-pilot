"use client";

import { useState, useTransition } from "react";
import { Button } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { DataTable, type DataTableColumn } from "mantine-datatable";
import type { InferSelectModel } from "drizzle-orm";
import { callAction } from "../../../../lib/actions/call";
import { priorityLabel, statusLabel } from "../../../../lib/labels";
import type { tasks } from "../../../../lib/db/schema";
import { restoreTaskAction } from "./actions";

type Priority = InferSelectModel<typeof tasks>["priority"];
type Status = InferSelectModel<typeof tasks>["status"];

export interface TrashTaskRow {
  id: string;
  title: string;
  priority: Priority;
  status: Status;
  /** 削除のたびに変わる値。復元後に再び削除された行を、復元済みの行と区別するために使う。 */
  deletedAt: number;
  deletedAtLabel: string;
}

function deletionKey(row: TrashTaskRow): string {
  return `${row.id}:${row.deletedAt}`;
}

export function TrashTable({ projectId, rows }: { projectId: string; rows: TrashTaskRow[] }) {
  const [pendingId, setPendingId] = useState<string | null>(null);
  // Server Action の revalidatePath によりサーバから最新の一覧が再取得されるが、
  // それを待たずに即座に一覧から消すため、復元済みの行をここでも保持する
  // （e2e で「復元ボタンで一覧から消える」ことを待ち時間なしに検証できるようにするため）。
  const [restoredKeys, setRestoredKeys] = useState<Set<string>>(new Set());
  const [isPending, startTransition] = useTransition();

  const visibleRows = rows.filter((row) => !restoredKeys.has(deletionKey(row)));

  function handleRestore(row: TrashTaskRow) {
    setPendingId(row.id);
    startTransition(async () => {
      try {
        const result = await callAction(() => restoreTaskAction(projectId, row.id));
        if (result.ok) {
          setRestoredKeys((prev) => new Set(prev).add(deletionKey(row)));
          notifications.show({ color: "green", message: "タスクを復元しました" });
        } else {
          notifications.show({
            color: "red",
            title: "復元に失敗しました",
            message: result.message,
          });
        }
      } finally {
        setPendingId(null);
      }
    });
  }

  const columns: DataTableColumn<TrashTaskRow>[] = [
    { accessor: "title", title: "タスク名" },
    {
      accessor: "status",
      title: "ステータス",
      render: (record) => statusLabel(record.status),
    },
    {
      accessor: "priority",
      title: "優先度",
      render: (record) => priorityLabel(record.priority),
    },
    { accessor: "deletedAtLabel", title: "削除日時" },
    {
      accessor: "actions",
      title: "",
      textAlign: "right",
      render: (record) => (
        <Button
          size="xs"
          variant="light"
          loading={isPending && pendingId === record.id}
          onClick={() => handleRestore(record)}
        >
          復元
        </Button>
      ),
    },
  ];

  return (
    // `style` ではなく `styles.table` を使う理由は `TasksPageClient.tsx` のコメントを参照。
    <DataTable<TrashTaskRow>
      withTableBorder
      withColumnBorders
      minHeight={160}
      styles={{ table: { minWidth: 600 } }}
      idAccessor="id"
      records={visibleRows}
      noRecordsText="ゴミ箱は空です"
      columns={columns}
    />
  );
}
