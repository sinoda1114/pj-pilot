"use client";

/**
 * `requireLogin` / `requireProjectOwner` が投げる例外の受け皿。Cookie はあるがセッションが
 * 無効、またはドメイン制限に反するときに届く。
 *
 * 本番ビルドの Next.js はエラーの詳細を取り除いてからクライアントへ渡すため、
 * `error.name` による出し分けはしない。
 *
 * 「プロジェクト一覧へ戻る」導線は置かない。`proxy.ts` は Cookie の有無しか見ないので、
 * この画面へ戻ってくるループになる。
 */
import { useEffect } from "react";
import { Button, Center, Stack, Text, Title } from "@mantine/core";
import Link from "next/link";

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <Center h="60vh">
      <Stack align="center" gap="sm">
        <Title order={2}>エラーが発生しました</Title>
        <Text c="dimmed" ta="center">
          セッションが無効になっているか、一時的な問題が発生した可能性があります。
        </Text>
        <Link href="/sign-in">
          <Button mt="sm">ログイン画面へ</Button>
        </Link>
      </Stack>
    </Center>
  );
}
