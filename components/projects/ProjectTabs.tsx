"use client";

/** 各タブは別ルートなので、選択状態は Mantine に持たせず `usePathname` で決める。 */
import { TabsList, TabsTab, Tabs } from "@mantine/core";
import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { segment: "tasks", label: "タスク" },
  { segment: "board", label: "ボード" },
  { segment: "gantt", label: "Gantt" },
  { segment: "trash", label: "ゴミ箱" },
  { segment: "settings", label: "設定" },
] as const;

export function ProjectTabs({ projectId }: { projectId: string }) {
  const pathname = usePathname();
  const active =
    TABS.find((tab) => pathname.startsWith(`/projects/${projectId}/${tab.segment}`))?.segment ??
    "tasks";

  return (
    <Tabs value={active}>
      <TabsList>
        {TABS.map((tab) => (
          <TabsTab
            key={tab.segment}
            value={tab.segment}
            renderRoot={(rootProps) => (
              <Link href={`/projects/${projectId}/${tab.segment}`} {...rootProps} />
            )}
          >
            {tab.label}
          </TabsTab>
        ))}
      </TabsList>
    </Tabs>
  );
}
