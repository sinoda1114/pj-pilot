import { expect, test, type BrowserContext } from "@playwright/test";
import { eq } from "drizzle-orm";
import { createDb } from "../lib/db/client";
import { session as sessionTable } from "../lib/db/schema";
import { createLoggedInSession } from "./helpers/auth";

const DAY_MS = 24 * 60 * 60 * 1000;

async function sessionCookieDaysLeft(context: BrowserContext): Promise<number> {
  const cookie = (await context.cookies()).find((c) => c.name.endsWith("session_token"));
  return cookie ? (cookie.expires * 1000 - Date.now()) / DAY_MS : 0;
}

test("ログインから日がたって画面を開くと、Cookie と DB の期限が両方とも延びる", async ({
  page,
  context,
}) => {
  const { userId } = await createLoggedInSession(context, {
    email: "e2e-session@example.com",
    name: "E2E Session",
  });
  const { db, client } = createDb();
  try {
    await db
      .update(sessionTable)
      .set({ expiresAt: new Date(Date.now() + 5 * DAY_MS) })
      .where(eq(sessionTable.userId, userId));

    await page.goto("/projects");

    await expect.poll(() => sessionCookieDaysLeft(context)).toBeGreaterThan(6.9);
    const rows = await db.select().from(sessionTable).where(eq(sessionTable.userId, userId));
    const longest = Math.max(...rows.map((row) => row.expiresAt.getTime()));
    expect((longest - Date.now()) / DAY_MS).toBeGreaterThan(6.9);
  } finally {
    client.close();
  }
});

test("同じタブを開いたまま日がたっても、Cookie と DB の期限が両方とも延びる", async ({
  page,
  context,
}) => {
  const { userId } = await createLoggedInSession(context, {
    email: "e2e-session-open-tab@example.com",
    name: "E2E Session Open Tab",
  });
  const { db, client } = createDb();
  const ownSessions = eq(sessionTable.userId, userId);
  try {
    await page.clock.install();
    const firstCheck = page.waitForResponse("**/api/auth/get-session");
    await page.goto("/projects");
    await firstCheck;
    await db
      .update(sessionTable)
      .set({ expiresAt: new Date(Date.now() + 5 * DAY_MS) })
      .where(ownSessions);

    await page.clock.fastForward("01:01:00");

    await expect.poll(() => sessionCookieDaysLeft(context)).toBeGreaterThan(6.9);
    const rows = await db.select().from(sessionTable).where(ownSessions);
    const longest = Math.max(...rows.map((row) => row.expiresAt.getTime()));
    expect((longest - Date.now()) / DAY_MS).toBeGreaterThan(6.9);
  } finally {
    client.close();
  }
});

for (const { code, text } of [
  { code: "access_denied", text: "ログインを取り消しました" },
  { code: "state_mismatch", text: "ログインの有効時間が過ぎた可能性があります" },
  { code: "email_not_verified", text: "メールアドレスが確認されていません" },
  { code: "email_not_allowed", text: "このメールアドレスは許可されていません" },
  { code: "internal_server_error", text: "しばらくしてから再度お試しください" },
]) {
  test(`ログインの失敗理由に合った案内を出す: ${code}`, async ({ page }) => {
    await page.goto(`/sign-in?error=${code}`);

    await expect(page.getByRole("alert").filter({ hasText: text })).toBeVisible();
  });
}

test("ログイン開始の回数制限にかかったら、待つよう日本語で伝える", async ({ page }) => {
  await page.route("**/api/auth/sign-in/social", (route) =>
    route.fulfill({
      status: 429,
      json: { message: "Too many requests. Please try again later." },
    }),
  );
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Googleでログイン" }).click();

  await expect(page.getByText("10秒ほど待ってから再度お試しください")).toBeVisible();
  await expect(page.getByText("Too many requests")).toHaveCount(0);
});

test("スマートフォンの幅でも、ヘッダーの利用者名が収まり、メニューで名前とメールを確認できる", async ({
  page,
  context,
}) => {
  const user = { email: "e2e-header-narrow@example.com", name: "とても長い名前の利用者 太郎" };
  await createLoggedInSession(context, user);
  await page.setViewportSize({ width: 375, height: 740 });
  await page.goto("/projects");

  const header = page.getByRole("banner");
  const menuButton = header.getByRole("button", { name: user.name });
  const [headerBox, buttonBox] = await Promise.all([
    header.boundingBox(),
    menuButton.boundingBox(),
  ]);
  expect(buttonBox!.y).toBeGreaterThanOrEqual(headerBox!.y);
  expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(headerBox!.y + headerBox!.height);
  expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(375);
  for (const link of await header.getByRole("link").all()) {
    expect((await link.boundingBox())!.height).toBeLessThan(30);
  }

  await menuButton.click();
  await expect(page.getByRole("menu")).toContainText(user.name);
  await expect(page.getByRole("menu")).toContainText(user.email);
});
