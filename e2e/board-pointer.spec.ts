import { expect, test, type CDPSession, type Page } from "@playwright/test";
import { createDb, type DbHandle } from "../lib/db/client";
import { createProject } from "../lib/projects/service";
import { setTaskAssignees } from "../lib/tasks/assignees";
import { createTask } from "../lib/tasks/service";
import { addSessionCookies, createTestUser } from "./helpers/auth";

/** キーボードでは再現できない、マウスとタッチによるカンバンの操作（キーボードは board.spec.ts）。 */
let session: Awaited<ReturnType<typeof createTestUser>>;
let handle: DbHandle;
let projectId: string;
let movedTaskId: string;

test.beforeAll(async () => {
  session = await createTestUser({ email: "e2e-board-pointer@example.com", name: "E2E Pointer" });
  handle = createDb();
});

test.afterAll(() => {
  handle.client.close();
});

test.beforeEach(async ({ context }) => {
  await addSessionCookies(context, session.cookies);
  const auth = { userId: session.userId };
  const project = await createProject(handle.db, auth, { name: `E2E ポインタ ${Date.now()}` });
  projectId = project.id;
  const dates = { startDate: "2026-08-10", endDate: "2026-08-12" };
  const moved = await createTask(handle.db, auth, projectId, {
    title: "動かす",
    status: "todo",
    ...dates,
  });
  movedTaskId = moved.id;
  for (const [index, title] of ["既存1", "既存2"].entries()) {
    await createTask(handle.db, auth, projectId, {
      title,
      status: "in_progress",
      boardOrder: index,
      ...dates,
    });
  }
});

async function columnTitles(page: Page, status: string): Promise<string[]> {
  const cards = page.getByTestId(`board-column-${status}`).getByTestId("board-card");
  return (await cards.allInnerTexts()).map((text) => text.split("\n")[0]!.trim());
}

function card(page: Page, title: string) {
  return page.getByTestId("board-card").filter({ hasText: title }).first();
}

async function centerOf(page: Page, title: string): Promise<{ x: number; y: number }> {
  const box = (await card(page, title).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

for (const { name, target, expected } of [
  {
    name: "別の列の最後のカードより下に落とすと、末尾に入る",
    target: async (page: Page) => {
      const box = (await card(page, "既存2").boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height + 60 };
    },
    expected: ["既存1", "既存2", "動かす"],
  },
  {
    name: "別の列のカードの上に落とすと、そのカードの位置に入る",
    target: (page: Page) => centerOf(page, "既存2"),
    expected: ["既存1", "動かす", "既存2"],
  },
]) {
  test(name, async ({ page }) => {
    await page.goto(`/projects/${projectId}/board`);
    const from = await centerOf(page, "動かす");
    const to = await target(page);

    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 15 });
    await page.waitForTimeout(200);
    await page.mouse.up();

    await expect.poll(() => columnTitles(page, "in_progress")).toEqual(expected);
    await page.waitForLoadState("networkidle");
    await page.reload();
    await expect.poll(() => columnTitles(page, "in_progress")).toEqual(expected);
  });
}

test("カードの上端を掴んでも、ポインターが最後のカードの上ならその位置に入る", async ({ page }) => {
  await page.goto(`/projects/${projectId}/board`);
  const source = (await card(page, "動かす").boundingBox())!;
  const last = (await card(page, "既存2").boundingBox())!;

  await page.mouse.move(source.x + source.width / 2, source.y + 6);
  await page.mouse.down();
  await page.mouse.move(last.x + last.width / 2, last.y + last.height - 8, { steps: 15 });
  await page.waitForTimeout(200);
  await page.mouse.up();

  await expect.poll(() => columnTitles(page, "in_progress")).toEqual(["既存1", "動かす", "既存2"]);
});

test("担当者名が __unassigned__ のタスクがあっても、カンバンを開いて絞り込める", async ({
  page,
}) => {
  await setTaskAssignees(handle.db, { userId: session.userId }, movedTaskId, ["__unassigned__"]);
  await page.goto(`/projects/${projectId}/board`);
  await expect(card(page, "動かす")).toBeVisible();

  await page.getByTestId("board-filter-assignee").getByRole("combobox").click();
  await page.getByRole("option", { name: "担当者なし" }).click();

  await expect.poll(() => columnTitles(page, "todo")).toEqual([]);
  expect(await columnTitles(page, "in_progress")).toEqual(["既存1", "既存2"]);
});

test.describe("タッチ操作", () => {
  test.use({ hasTouch: true, viewport: { width: 700, height: 500 } });

  async function touch(
    client: CDPSession,
    type: "touchStart" | "touchMove" | "touchEnd",
    point?: { x: number; y: number },
  ): Promise<void> {
    await client.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
  }

  async function swipe(
    page: Page,
    from: { x: number; y: number },
    to: { x: number; y: number },
    holdMs: number,
  ): Promise<void> {
    const client = await page.context().newCDPSession(page);
    await touch(client, "touchStart", from);
    await page.waitForTimeout(holdMs);
    for (let step = 1; step <= 10; step += 1) {
      await touch(client, "touchMove", {
        x: from.x + ((to.x - from.x) * step) / 10,
        y: from.y + ((to.y - from.y) * step) / 10,
      });
      await page.waitForTimeout(20);
    }
    await touch(client, "touchEnd");
  }

  test("長押ししてから動かすと、カードを別の列へ移せる", async ({ page }) => {
    await page.goto(`/projects/${projectId}/board`);

    await swipe(page, await centerOf(page, "動かす"), await centerOf(page, "既存1"), 400);

    await expect
      .poll(() => columnTitles(page, "in_progress"))
      .toEqual(["動かす", "既存1", "既存2"]);
  });

  test("カードの上をすぐになぞると、移動せずに画面がスクロールする", async ({ page }) => {
    for (let index = 0; index < 8; index += 1) {
      await createTask(handle.db, { userId: session.userId }, projectId, {
        title: `長い列${index}`,
        status: "todo",
        startDate: "2026-08-10",
        endDate: "2026-08-12",
      });
    }
    await page.goto(`/projects/${projectId}/board`);
    const from = await centerOf(page, "動かす");

    await swipe(page, from, { x: from.x, y: from.y - 200 }, 0);

    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(50);
    expect((await columnTitles(page, "todo"))[0]).toBe("動かす");
  });
});
