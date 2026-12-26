import { expect, test, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { createDb, type DbHandle } from "../lib/db/client";
import { taskDependencies, tasks } from "../lib/db/schema";
import { createDependency } from "../lib/dependencies/service";
import { createProject } from "../lib/projects/service";
import { createTask } from "../lib/tasks/service";
import { addSessionCookies, createTestUser } from "./helpers/auth";

/** 日表示の既定のセル幅（1日 = 100px）。 */
const DAY_PX = 100;
const MOVED_TOAST = /件のタスクを移動しました/;

let session: Awaited<ReturnType<typeof createTestUser>>;
let handle: DbHandle;
let projectId: string;

test.beforeAll(async () => {
  session = await createTestUser({ email: "e2e-gantt-editing@example.com", name: "E2E Gantt編集" });
  handle = createDb();
});

test.afterAll(() => {
  handle.client.close();
});

test.beforeEach(async ({ context }) => {
  await addSessionCookies(context, session.cookies);
  const project = await createProject(
    handle.db,
    { userId: session.userId },
    { name: `E2E Gantt編集 ${Date.now()}` },
  );
  projectId = project.id;
});

type NewTask = Omit<Parameters<typeof createTask>[3], "title">;

async function addTask(title: string, input: NewTask): Promise<string> {
  const task = await createTask(handle.db, { userId: session.userId }, projectId, {
    title,
    ...input,
  });
  return task.id;
}

/** 先行A（08-10〜08-14）→ 後続B（08-15〜08-16）。 */
async function addChain(): Promise<{ a: string; b: string }> {
  const a = await addTask("先行A", { startDate: "2026-08-10", endDate: "2026-08-14" });
  const b = await addTask("後続B", {
    startDate: "2026-08-15",
    endDate: "2026-08-16",
    sortOrder: 1,
  });
  await createDependency(handle.db, { userId: session.userId }, projectId, a, b);
  return { a, b };
}

async function savedDates(id: string): Promise<string> {
  const [row] = await handle.db.select().from(tasks).where(eq(tasks.id, id));
  return `${row!.startDate}〜${row!.endDate}`;
}

async function openGantt(page: Page): Promise<void> {
  await page.goto(`/projects/${projectId}/gantt`);
  await expect(page.locator(".wx-bar").first()).toBeVisible();
}

function bar(page: Page, title: string) {
  return page.locator(".wx-bar").filter({ hasText: title }).first();
}

async function dragBar(
  page: Page,
  title: string,
  deltaX: number,
  grab: "left" | "center" = "center",
): Promise<void> {
  const box = (await bar(page, title).boundingBox())!;
  const x = grab === "left" ? box.x + 3 : box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaX, y, { steps: 10 });
  await page.mouse.up();
}

async function rowTitles(page: Page): Promise<string[]> {
  const rows = await page.locator(".wx-grid .wx-body .wx-row").allInnerTexts();
  return rows.map((row) => row.trim().split("\n")[0]!.trim());
}

/** 目盛りの下段（日表示なら日付、月表示なら「8月」など）と、そのセル幅。 */
async function scale(page: Page): Promise<{ unit: "day" | "month"; width: number }> {
  const cell = page.locator(".wx-scale .wx-row").last().locator(".wx-cell").nth(1);
  const width = Math.round((await cell.boundingBox())!.width);
  return { unit: (await cell.innerText()).endsWith("月") ? "month" : "day", width };
}

async function zoom(page: Page, direction: "in" | "out", times: number): Promise<void> {
  const chart = (await page.locator(".wx-chart").boundingBox())!;
  await page.mouse.move(chart.x + 200, chart.y + 80);
  await page.keyboard.down("Control");
  for (let i = 0; i < times; i += 1) {
    await page.mouse.wheel(0, direction === "out" ? 100 : -100);
    await page.waitForTimeout(100);
  }
  await page.keyboard.up("Control");
}

test("左端を引くと開始日だけが変わり、後続は動かない", async ({ page }) => {
  const { a, b } = await addChain();
  await openGantt(page);

  await dragBar(page, "先行A", DAY_PX, "left");

  await expect(page.getByText(MOVED_TOAST)).toBeVisible();
  expect(await savedDates(a)).toBe("2026-08-11〜2026-08-14");
  expect(await savedDates(b)).toBe("2026-08-15〜2026-08-16");
  await expect
    .poll(async () => Math.round((await bar(page, "先行A").boundingBox())!.width))
    .toBeLessThanOrEqual(4 * DAY_PX);
});

for (const { direction, deltaX, expected } of [
  { direction: "前", deltaX: -DAY_PX, expected: "2026-08-11〜2026-08-11" },
  { direction: "後ろ", deltaX: DAY_PX, expected: "2026-08-13〜2026-08-13" },
]) {
  test(`マイルストーンを${direction}へ動かすと、開始日と終了日が一緒に動く`, async ({ page }) => {
    const id = await addTask("節目", {
      type: "milestone",
      startDate: "2026-08-12",
      endDate: "2026-08-12",
    });
    await openGantt(page);

    await dragBar(page, "節目", deltaX);

    await expect(page.getByText(MOVED_TOAST)).toBeVisible();
    expect(await savedDates(id)).toBe(expected);
  });
}

test("マイルストーンの移動を保存できなかったら、元の位置に戻す", async ({ page }) => {
  await addTask("節目", { type: "milestone", startDate: "2026-08-12", endDate: "2026-08-12" });
  await openGantt(page);
  const before = (await bar(page, "節目").boundingBox())!.x;
  await page.route("**/gantt", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );

  await dragBar(page, "節目", DAY_PX);

  await expect(page.getByText("移動に失敗しました")).toBeVisible();
  await expect.poll(async () => (await bar(page, "節目").boundingBox())!.x).toBeCloseTo(before, 0);
});

test("縮小すると月表示になり、拡大すると日表示に戻る", async ({ page }) => {
  await addTask("長いタスク", { startDate: "2026-01-10", endDate: "2027-06-30" });
  await openGantt(page);
  expect((await scale(page)).unit).toBe("day");

  await zoom(page, "in", 8);
  expect((await scale(page)).unit).toBe("day");

  await zoom(page, "out", 16);
  expect((await scale(page)).unit).toBe("month");

  await zoom(page, "in", 16);
  expect((await scale(page)).unit).toBe("day");
});

test("ドラッグの後も、ズームと折りたたみを保つ", async ({ page }) => {
  const parentId = await addTask("親", {
    type: "summary",
    startDate: "2026-08-10",
    endDate: "2026-08-12",
  });
  await addTask("子", { parentId, startDate: "2026-08-10", endDate: "2026-08-12" });
  const moved = await addTask("動かす", {
    startDate: "2026-08-10",
    endDate: "2026-12-10",
    sortOrder: 1,
  });
  await openGantt(page);
  await zoom(page, "out", 12);
  await page.locator(".wx-grid .wx-toggle-icon").first().click();
  await expect.poll(() => rowTitles(page)).toEqual(["親", "動かす"]);
  const before = await scale(page);
  expect(before.unit).toBe("month");

  await dragBar(page, "動かす", 60);

  await expect(page.getByText(MOVED_TOAST)).toBeVisible();
  expect(await savedDates(moved)).not.toBe("2026-08-10〜2026-12-10");
  // サーバーから取り直した一覧が届いた後に戻っていないことを見る。
  await page.waitForLoadState("networkidle");
  expect(await scale(page)).toEqual(before);
  expect(await rowTitles(page)).toEqual(["親", "動かす"]);
});

test("行をドラッグしても、保存されない並び替えは起きない", async ({ page }) => {
  await addChain();
  await openGantt(page);
  expect(await rowTitles(page)).toEqual(["先行A", "後続B"]);

  const from = (await page.locator(".wx-grid .wx-body .wx-row").first().boundingBox())!;
  await page.mouse.move(from.x + 60, from.y + from.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.move(from.x + 60, from.y + from.height * 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(300);

  expect(await rowTitles(page)).toEqual(["先行A", "後続B"]);
});

test("Shift を押したまま別のタブへ移って離しても、次のドラッグは後続と連動する", async ({
  page,
}) => {
  const { b } = await addChain();
  await openGantt(page);

  // 別のタブで離すと keyup はこのページに届かない。
  await page.evaluate(() =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true })),
  );
  await dragBar(page, "先行A", DAY_PX);

  await expect(page.getByText("2件のタスクを移動しました")).toBeVisible();
  expect(await savedDates(b)).toBe("2026-08-16〜2026-08-17");
});

test("Shift を押しながらドラッグすると、後続は動かない", async ({ page }) => {
  const { b } = await addChain();
  await openGantt(page);

  await page.keyboard.down("Shift");
  await dragBar(page, "先行A", DAY_PX);
  await page.keyboard.up("Shift");

  await expect(page.getByText("1件のタスクを移動しました")).toBeVisible();
  expect(await savedDates(b)).toBe("2026-08-15〜2026-08-16");
});

test("移動の後に他の人が日付を直していたら、「元に戻す」で上書きしない", async ({ page }) => {
  const { a, b } = await addChain();
  await openGantt(page);
  await dragBar(page, "先行A", DAY_PX);
  await expect(page.getByText("2件のタスクを移動しました")).toBeVisible();
  await handle.db
    .update(tasks)
    .set({ startDate: "2026-09-01", endDate: "2026-09-02" })
    .where(eq(tasks.id, b));

  await page.getByRole("button", { name: "元に戻す" }).click();

  await expect(page.getByText("元に戻せませんでした")).toBeVisible();
  expect(await savedDates(a)).toBe("2026-08-11〜2026-08-15");
  expect(await savedDates(b)).toBe("2026-09-01〜2026-09-02");
});

test("501件が連動したときは、必ず失敗する「元に戻す」を出さない", async ({ page }) => {
  const first = await addTask("起点", { startDate: "2026-08-10", endDate: "2026-08-12" });
  const followers = await handle.db
    .insert(tasks)
    .values(
      Array.from({ length: 500 }, (_, index) => ({
        projectId,
        title: `後続${index}`,
        startDate: "2026-08-13",
        endDate: "2026-08-14",
        sortOrder: index + 1,
      })),
    )
    .returning({ id: tasks.id });
  await handle.db
    .insert(taskDependencies)
    .values(followers.map(({ id }) => ({ projectId, predecessorId: first, successorId: id })));
  await openGantt(page);

  await dragBar(page, "起点", DAY_PX);

  await expect(page.getByText("501件のタスクを移動しました")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("件数が多いため、元に戻せません")).toBeVisible();
  await expect(page.getByRole("button", { name: "元に戻す" })).toHaveCount(0);
});
