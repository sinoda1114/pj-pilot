"use client";

import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({
  // 同じタブを開いたまま使い続けても期限が延びるよう、1時間ごとに確認する（単位は秒）。
  sessionOptions: { refetchInterval: 60 * 60 },
});
