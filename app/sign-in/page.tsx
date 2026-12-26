/**
 * サインイン画面（決定D-04/D-07）。Google OAuthのみ。ログインに失敗すると、
 * Better Authが理由を `error` パラメータに付けてこの画面へリダイレクトする。
 */
import { Alert, Center, Stack, Text, Title } from "@mantine/core";
import { GoogleSignInButton } from "../../components/auth/GoogleSignInButton";
import { signInErrorMessage } from "../../lib/auth/sign-in-error";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const failure = error ? signInErrorMessage(error) : null;

  return (
    <Center h="60vh">
      <Stack align="center" gap="md" maw={360}>
        <Title order={2}>pj-pilot</Title>
        <Text c="dimmed" ta="center">
          社内チーム向けの総合プロジェクト管理ツールです。
        </Text>
        {failure ? (
          <Alert color="red" title={failure.title} w="100%">
            {failure.message}
          </Alert>
        ) : null}
        <GoogleSignInButton />
      </Stack>
    </Center>
  );
}
