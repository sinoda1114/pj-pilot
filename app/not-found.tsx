/**
 * 全体共通の404ページ。
 *
 * `component` に next/link の `Link`（関数）を渡すと、Server Component から Client Component へ
 * 関数を渡せず実行時エラーになる。`Link` で `Button` を包むと `<a><button>` という不正な入れ子になる。
 * そのため `component="a"` を使う（プリフェッチは効かないが、404 では問題にならない）。
 */
import { Button, Center, Stack, Text, Title } from "@mantine/core";

export default function NotFound() {
  return (
    <Center h="60vh">
      <Stack align="center" gap="sm">
        <Title order={2}>ページが見つかりません</Title>
        <Text c="dimmed">お探しのページは存在しないか、削除された可能性があります。</Text>
        <Button component="a" href="/projects" mt="sm">
          プロジェクト一覧へ戻る
        </Button>
      </Stack>
    </Center>
  );
}
