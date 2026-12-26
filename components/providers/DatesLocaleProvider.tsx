"use client";

/**
 * `dayjs/locale/ja` は、ブラウザ側の dayjs に登録するため "use client" のここで読み込む。
 * Server Component（`app/layout.tsx`）に書くとサーバー側にしか登録されず、
 * `locale="ja"` を渡してもカレンダーが英語のままになる。
 */
import "dayjs/locale/ja";
import { DatesProvider } from "@mantine/dates";

export function DatesLocaleProvider({ children }: { children: React.ReactNode }) {
  return <DatesProvider settings={{ locale: "ja" }}>{children}</DatesProvider>;
}
