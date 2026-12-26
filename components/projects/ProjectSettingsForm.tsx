"use client";

import { useState } from "react";
import { Card, Stack, Switch, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useRouter } from "next/navigation";
import { updateProjectAction } from "../../app/projects/actions";

export interface ProjectSettingsFormProps {
  projectId: string;
  dependencySyncEnabled: boolean;
}

export function ProjectSettingsForm({ projectId, dependencySyncEnabled }: ProjectSettingsFormProps) {
  const router = useRouter();
  const [checked, setChecked] = useState(dependencySyncEnabled);
  const [submitting, setSubmitting] = useState(false);

  // 例外のときは保存できたか分からないので、下の catch でいったん前の値へ戻す。
  // 実際には保存されていた場合は、`router.refresh()` で届く props の変化をここで検知して直す。
  const [prevDependencySyncEnabled, setPrevDependencySyncEnabled] = useState(dependencySyncEnabled);
  if (dependencySyncEnabled !== prevDependencySyncEnabled) {
    setPrevDependencySyncEnabled(dependencySyncEnabled);
    setChecked(dependencySyncEnabled);
  }

  async function handleChange(value: boolean) {
    const previous = checked;
    setChecked(value);
    setSubmitting(true);
    try {
      const result = await updateProjectAction(projectId, { dependencySyncEnabled: value });
      if (!result.ok) {
        setChecked(previous);
        notifications.show({ color: "red", title: "更新に失敗しました", message: result.message });
        return;
      }
      notifications.show({
        color: "green",
        message: value ? "依存連動をONにしました" : "依存連動をOFFにしました",
      });
      router.refresh();
    } catch (error) {
      setChecked(previous);
      notifications.show({
        color: "red",
        title: "予期しないエラーが発生しました",
        message: error instanceof Error ? error.message : "しばらくしてから再度お試しください",
      });
      router.refresh();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card withBorder padding="md" maw={480}>
      <Stack gap="xs">
        <Switch
          label="依存連動"
          description="タスクの日付を移動したとき、依存する後続タスクを自動で連動させます。OFFにすると移動したタスクのみが動きます。"
          checked={checked}
          disabled={submitting}
          onChange={(event) => void handleChange(event.currentTarget.checked)}
        />
        {checked && (
          <Text size="xs" c="dimmed">
            ONの状態でも、ドラッグ中にShiftキーを押すとその操作だけ一時的に連動を切れます。
          </Text>
        )}
      </Stack>
    </Card>
  );
}
