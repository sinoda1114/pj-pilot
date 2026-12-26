"use client";

/** ボタンは誰にでも見せ、owner かどうかはサーバ側で判定する（決定 D-15）。 */
import { useTransition } from "react";
import { Button } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useRouter } from "next/navigation";
import { restoreProjectAction } from "../../app/projects/actions";
import { callAction } from "../../lib/actions/call";

export function RestoreProjectButton({
  projectId,
  projectName,
}: {
  projectId: string;
  projectName: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  // 削除と違い、復元は元に戻せる（また削除すればよい）操作なので確認モーダルは挟まない。
  const handleClick = () => {
    startTransition(async () => {
      const result = await callAction(() => restoreProjectAction(projectId));
      if (result.ok) {
        notifications.show({
          color: "green",
          title: "復元しました",
          message: `「${projectName}」を一覧に戻しました`,
        });
        router.refresh();
      } else {
        notifications.show({
          color: "red",
          title: "復元に失敗しました",
          message: result.message,
        });
      }
    });
  };

  return (
    <Button
      variant="light"
      size="xs"
      onClick={handleClick}
      loading={isPending}
      disabled={isPending}
      data-testid={`restore-project-${projectId}`}
    >
      復元
    </Button>
  );
}
