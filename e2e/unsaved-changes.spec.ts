import { expect, test, type Page } from "@playwright/test";
import { createDb } from "../lib/db/client";
import { createProject, deleteProject } from "../lib/projects/service";
import { deleteTask } from "../lib/tasks/deletion";
import { createTask } from "../lib/tasks/service";
import { addSessionCookies, createTestUser } from "./helpers/auth";

/** 画面だけが変わり、保存されていないことに気づけない状態を作らないことを確認する。 */
const CONNECTION_ERROR = /サーバーと通信できませんでした/;
const KEY_SETTLE_MS = 200;

let session: Awaited<ReturnType<typeof createTestUser>>;
let projectId: string;

test.beforeAll(async () => {
  session = await createTestUser({ email: "e2e-unsaved@example.com", name: "E2E Unsaved" });
});

test.beforeEach(async ({ context }) => {
  await addSessionCookies(context, session.cookies);

  const { db, client } = createDb();
  try {
    const authSession = { userId: session.userId };
    const project = await createProject(db, authSession, { name: `E2E 保存失敗 ${Date.now()}` });
    projectId = project.id;
    for (const [index, title] of ["保存A", "保存B"].entries()) {
      await createTask(db, authSession, projectId, {
        title,
        startDate: "2026-08-10",
        endDate: "2026-08-12",
        progress: 30,
        status: "todo",
        boardOrder: index,
      });
    }
  } finally {
    client.close();
  }
});

/** Server Action の通信だけを切断する。`delayMs` は、確定待ちの間に次の操作を重ねるために使う。 */
async function failServerActions(page: Page, delayMs = 0): Promise<void> {
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() !== "POST" || !request.headers()["next-action"]) {
      await route.fallback();
      return;
    }
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.abort("connectionfailed");
  });
}

async function openGantt(page: Page) {
  await page.goto(`/projects/${projectId}/gantt`);
  await expect(page.locator(".wx-bar")).toHaveCount(2);
}

async function dragFirstBar(page: Page, deltaX: number): Promise<void> {
  const box = (await page.locator(".wx-bar").first().boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaX, y, { steps: 10 });
  await page.mouse.up();
}

async function firstBarX(page: Page): Promise<number> {
  return Math.round((await page.locator(".wx-bar").first().boundingBox())!.x);
}

async function columnTitles(page: Page, status: string): Promise<string[]> {
  const cards = page.getByTestId(`board-column-${status}`).getByTestId("board-card");
  return (await cards.allInnerTexts()).map((text) => text.split("\n")[0]!.trim());
}

async function moveCardRight(page: Page, title: string): Promise<void> {
  await page.getByTestId("board-card").filter({ hasText: title }).first().focus();
  for (const key of ["Space", "ArrowRight", "Space"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(KEY_SETTLE_MS);
  }
}

test("Gantt: 移動の通信に失敗したら元の位置へ戻して通知する", async ({ page }) => {
  await openGantt(page);
  const before = await firstBarX(page);
  await failServerActions(page);

  await dragFirstBar(page, 200);

  await expect(page.getByText(CONNECTION_ERROR)).toBeVisible();
  await expect.poll(() => firstBarX(page)).toBe(before);
});

test("Gantt: 確定待ちの間に重ねた移動も失敗したら、最初の位置へ戻す", async ({ page }) => {
  await openGantt(page);
  const before = await firstBarX(page);
  await failServerActions(page, 1500);

  await dragFirstBar(page, 100);
  await dragFirstBar(page, 100);
  expect(await firstBarX(page)).toBe(before + 200);

  await expect(page.getByText(CONNECTION_ERROR)).toHaveCount(2);
  await expect.poll(() => firstBarX(page)).toBe(before);
});

test("Gantt: 「元に戻す」の通信に失敗したら通知する", async ({ page }) => {
  await openGantt(page);
  await dragFirstBar(page, 100);
  await expect(page.getByText(/件のタスクを移動しました/)).toBeVisible();
  await failServerActions(page);

  await page.getByRole("button", { name: "元に戻す" }).click();

  await expect(page.getByText(CONNECTION_ERROR)).toBeVisible();
});

for (const keys of [["Backspace"], ["Control+d"], ["Control+c", "Control+v"]]) {
  test(`Gantt: ${keys.join(" → ")} を押してもタスクは消えも増えもしない`, async ({ page }) => {
    await openGantt(page);
    await page.locator(".wx-bar").first().click();
    for (const key of keys) await page.keyboard.press(key);
    await page.waitForTimeout(KEY_SETTLE_MS);
    await expect(page.locator(".wx-bar")).toHaveCount(2);
  });
}

test("Gantt: 保存されない進捗つまみを出さない", async ({ page }) => {
  await openGantt(page);
  await page.locator(".wx-bar").first().hover();
  await expect(page.locator(".wx-progress-marker:visible")).toHaveCount(0);
});

test("カンバン: 移動の通信に失敗したら元の列へ戻して通知する", async ({ page }) => {
  await page.goto(`/projects/${projectId}/board`);
  await failServerActions(page);

  await moveCardRight(page, "保存A");

  await expect(page.getByText(CONNECTION_ERROR)).toBeVisible();
  await expect.poll(() => columnTitles(page, "todo")).toEqual(["保存A", "保存B"]);
});

test("カンバン: 確定待ちの間に重ねた移動も失敗したら、両方を元の列へ戻す", async ({ page }) => {
  await page.goto(`/projects/${projectId}/board`);
  await failServerActions(page, 2500);

  await moveCardRight(page, "保存A");
  await moveCardRight(page, "保存B");
  expect(await columnTitles(page, "todo")).toEqual([]);

  await expect(page.getByText(CONNECTION_ERROR)).toHaveCount(2, { timeout: 10_000 });
  await expect.poll(() => columnTitles(page, "todo")).toEqual(["保存A", "保存B"]);
});

test.describe("プロジェクトとゴミ箱: 通信に失敗したら、画面を保ったまま通知する", () => {
  /** 通知が出て、エラー画面に置き換わっていないこと。 */
  async function expectNotifiedInPlace(page: Page, path: string): Promise<void> {
    await expect(page.getByText(CONNECTION_ERROR)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByRole("main")).toBeVisible();
  }

  test("タスクの復元", async ({ page }) => {
    const { db, client } = createDb();
    try {
      const task = await createTask(db, { userId: session.userId }, projectId, {
        title: "削除済み",
        startDate: "2026-08-10",
        endDate: "2026-08-12",
      });
      await deleteTask(db, { userId: session.userId }, task.id);
    } finally {
      client.close();
    }
    await page.goto(`/projects/${projectId}/trash`);
    await failServerActions(page);

    await page.getByRole("button", { name: "復元" }).click();

    await expectNotifiedInPlace(page, "/trash");
    await expect(page.getByRole("row", { name: /削除済み/ })).toBeVisible();
  });

  test("プロジェクトの作成", async ({ page }) => {
    await page.goto("/projects");
    await failServerActions(page);

    await page.getByRole("button", { name: "プロジェクトを作成" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("プロジェクト名").fill("保存されない名前");
    await dialog.getByRole("button", { name: "作成" }).click();

    await expect(page.getByText(CONNECTION_ERROR)).toBeVisible();
    await expect(dialog.getByLabel("プロジェクト名")).toHaveValue("保存されない名前");
  });

  test("プロジェクトの編集", async ({ page }) => {
    await page.goto("/projects");
    await failServerActions(page);

    await page.getByTestId(`edit-project-${projectId}`).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("プロジェクト名").fill("保存されない名前");
    await dialog.locator('button[type="submit"]').click();

    await expect(page.getByText(CONNECTION_ERROR)).toBeVisible();
    await expect(dialog.getByLabel("プロジェクト名")).toHaveValue("保存されない名前");
  });

  test("プロジェクトの削除と復元", async ({ page }) => {
    await page.goto("/projects");
    await failServerActions(page);
    await page.getByTestId(`delete-project-${projectId}`).click();
    await page.getByRole("button", { name: "削除する" }).click();

    await expectNotifiedInPlace(page, "/projects");
    await expect(page.getByTestId(`delete-project-${projectId}`)).toBeVisible();

    const { db, client } = createDb();
    try {
      await deleteProject(db, { userId: session.userId }, projectId);
    } finally {
      client.close();
    }
    await page.goto("/projects");
    await page.getByTestId(`restore-project-${projectId}`).click();

    await expectNotifiedInPlace(page, "/projects");
    await expect(page.getByTestId(`restore-project-${projectId}`)).toBeVisible();
  });
});
