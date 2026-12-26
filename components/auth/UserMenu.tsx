"use client";

/**
 * ヘッダーに表示するログイン中ユーザー表示 + ログアウト（`components/dev/DevUserSwitcher.tsx`
 * の置き換え）。表示専用の情報（名前/email）は `AuthSession`（`userId`のみ）を
 * 経由せず `app/layout.tsx` から直接渡される（`lib/auth/session.ts` の
 * `getFullSession()` 参照）。
 */
import { useState } from "react";
import {
  Group,
  Menu,
  MenuDropdown,
  MenuItem,
  MenuLabel,
  MenuTarget,
  Text,
  UnstyledButton,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useRouter } from "next/navigation";
import { authClient } from "../../lib/auth-client";

export interface UserMenuProps {
  name: string;
  email: string;
}

export function UserMenu({ name, email }: UserMenuProps) {
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);
  // 値は使わない。表示時、タブに戻った時、1時間ごとに `/api/auth/get-session` を呼び、
  // ログイン期限を Cookie と DB の両方で延ばすために購読する。
  authClient.useSession();

  async function handleSignOut() {
    setSigningOut(true);
    // authClient.signOut()も`signIn.social`と同じくAPIレベルのエラーは
    // `{ data, error }` で返る（例外はthrowしない）。見ずに遷移すると、
    // 失敗時にCookieが残ったままUIだけログアウトしたように見えてしまう
    // （Cursor Bugbot指摘）。
    const { error } = await authClient.signOut();
    if (error) {
      setSigningOut(false);
      notifications.show({
        color: "red",
        title: "ログアウトに失敗しました",
        message: error.message ?? "しばらくしてから再度お試しください",
      });
      return;
    }
    router.push("/sign-in");
    router.refresh();
  }

  return (
    <Menu position="bottom-end">
      <MenuTarget>
        <UnstyledButton disabled={signingOut} miw={0}>
          <Group gap="xs" wrap="nowrap">
            <Text size="sm" fw={500} truncate>
              {name}
            </Text>
            <Text size="xs" c="dimmed" truncate visibleFrom="sm">
              {email}
            </Text>
          </Group>
        </UnstyledButton>
      </MenuTarget>
      <MenuDropdown>
        <MenuLabel hiddenFrom="sm">
          {name}
          <br />
          {email}
        </MenuLabel>
        <MenuItem onClick={() => void handleSignOut()} disabled={signingOut}>
          ログアウト
        </MenuItem>
      </MenuDropdown>
    </Menu>
  );
}
