"use client";

/**
 * ゴミ箱一覧テーブル（Client Component）。
 *
 * 注意: Next.js 16 + Turbopack のこのリポジトリでは、Mantine のコンパウンドコンポーネント
 * （ドット記法 `Component.Sub`）の静的プロパティが実描画時に `undefined` になり
 * "Element type is invalid" で 500 になる不具合を実機確認済み。そのため `DataTable` を含め
 * ここで使う全コンポーネントはドット記法を使わないフラットな named export のみを使う。
 */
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
  /** 表示用に整形済みの文字列（page.tsx 側でフォーマットして渡す）。 */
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
    // `TasksPageClient.tsx` と同じ理由（列に `width` を指定していないため、
    // 狭い画面幅で見出し文字が縦積みになる、M6 #35）で `minWidth` を与える。
    // `style` ではなく `styles={{ table: {...} }}` を使うのは、`style` が
    // `ScrollArea` を含む最外殻のルート要素に適用されてしまい、意図した
    // 「テーブル内だけの横スクロール」ではなくページ全体が横スクロールして
    // しまうため（Devin Reviewの指摘、実機確認済み。詳細は
    // `TasksPageClient.tsx` のコメント参照）。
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
