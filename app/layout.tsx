import "@mantine/core/styles.css";
import "@mantine/notifications/styles.css";
// `@mantine/charts` も自身のCSSを明示的にimportしないと、軸ラベル・凡例・
// ツールチップの見た目が崩れる（`mantine-datatable` と同じ事情）。
import "@mantine/charts/styles.css";
// `mantine-datatable` は自身のCSSを明示的にimportしないと、空状態オーバーレイ
// （`noRecordsText`）の位置決めCSSが効かず、レコードが存在するテーブルの上にも
// 「タスクがありません」が重なって表示されてしまう（実機のスクリーンショットで
// 確認済み。M6 #34/#35）。
import "mantine-datatable/styles.css";

import type { Metadata } from "next";
import Link from "next/link";
import {
  AppShell,
  AppShellHeader,
  AppShellMain,
  ColorSchemeScript,
  Group,
  MantineProvider,
  Text,
  mantineHtmlProps,
} from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { Notifications } from "@mantine/notifications";
import { DatesLocaleProvider } from "../components/providers/DatesLocaleProvider";
import { UserMenu } from "../components/auth/UserMenu";
import { getFullSession, getSession } from "../lib/auth/session";

export const metadata: Metadata = {
  title: "pj-pilot",
  description: "社内チーム向けの総合プロジェクト管理ツール",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // 表示用の名前とメールは `getFullSession()` から取るが、出すかどうかは `getSession()`
  // （ドメイン制限を確認済み）で決める。`getFullSession()` だけで決めると、許可から外れた利用者にも
  // ナビが表示され、何を押してもエラーになる。どちらも `cache()` 越しなので DB アクセスは増えない。
  const session = await getSession();
  const fullSession = session ? await getFullSession() : null;

  return (
    <html lang="ja" {...mantineHtmlProps}>
      <head>
        <ColorSchemeScript />
      </head>
      <body>
        <MantineProvider>
          <DatesLocaleProvider>
            <ModalsProvider>
              <Notifications />
              <AppShell header={{ height: 56 }} padding="md">
                <AppShellHeader>
                  <Group h="100%" px="md" gap="sm" justify="space-between" wrap="nowrap">
                    <Group
                      gap="clamp(0.625rem, 3vw, 1.25rem)"
                      wrap="nowrap"
                      style={{ flexShrink: 0 }}
                    >
                      <Text fw={700}>pj-pilot</Text>
                      {/*
                        Mantine の polymorphic な `component` prop に next/link の Link を
                        直接渡すと、Server Component（このファイル）から Client Component
                        （Mantine Anchor）の境界を関数値のまま越えようとして
                        "Functions cannot be passed directly to Client Components" で
                        実行時エラーになる（app/projects/page.tsx と同じ罠。実際に踏んで確認済み）。
                        Link で Text を包む形にすれば、関数そのものを props として
                        越境させずに済む。
                      */}
                      {fullSession ? (
                        <Group gap="clamp(0.625rem, 3vw, 1rem)" wrap="nowrap">
                          <Link href="/projects">
                            <Text component="span" size="sm">
                              プロジェクト
                            </Text>
                          </Link>
                          <Link href="/dashboard">
                            <Text component="span" size="sm">
                              ダッシュボード
                            </Text>
                          </Link>
                        </Group>
                      ) : null}
                    </Group>
                    {fullSession ? (
                      <UserMenu name={fullSession.user.name} email={fullSession.user.email} />
                    ) : null}
                  </Group>
                </AppShellHeader>
                <AppShellMain>{children}</AppShellMain>
              </AppShell>
            </ModalsProvider>
          </DatesLocaleProvider>
        </MantineProvider>
      </body>
    </html>
  );
}
