import { expect, test } from "@playwright/test";

/** 代表的な画面だけを実際に開いて確かめる。全画面が対象になっているかは `proxy.test.ts` が確かめる。 */
const PROTECTED_PATHS = [
  "/projects",
  "/projects/does-not-exist/tasks",
  "/projects/does-not-exist/board",
  "/projects/does-not-exist/gantt",
  "/dashboard",
];

// Cookie を注入しない（他のスペックと違い `addSessionCookies` を呼ばない）ことで
// 未ログイン状態を作る。`test.use` で明示し、ブラウザ状態の持ち越しも断つ。
test.use({ storageState: { cookies: [], origins: [] } });

for (const path of PROTECTED_PATHS) {
  test(`未ログインで ${path} を開くとログイン画面へ飛ばされる`, async ({ page }) => {
    await page.goto(path);

    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByRole("button", { name: "Googleでログイン" })).toBeVisible();
  });
}

test("ログイン画面自体は未ログインでも開ける（リダイレクトのループにならない）", async ({
  page,
}) => {
  await page.goto("/sign-in");

  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("button", { name: "Googleでログイン" })).toBeVisible();
});
