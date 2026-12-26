import { test, expect } from "@playwright/test";
import { createLoggedInSession } from "./helpers/auth";

test("プロジェクトの作成・編集・削除が一気通貫で行える", async ({ page, context }) => {
  await createLoggedInSession(context, {
    email: "e2e-project-crud@example.com",
    name: "E2E Project CRUD",
  });

  const uniqueSuffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const createdName = `E2Eテストプロジェクト ${uniqueSuffix}`;
  const renamedName = `E2Eテストプロジェクト（編集後） ${uniqueSuffix}`;

  await page.goto("/projects");

  await page.getByRole("button", { name: "プロジェクトを作成" }).click();
  const createModal = page.getByRole("dialog", { name: "プロジェクトを作成" });
  await createModal.getByLabel("プロジェクト名").fill(createdName);
  await createModal.getByLabel("説明").fill("E2Eテストで作成したプロジェクトです");
  await createModal.getByRole("button", { name: "作成" }).click();

  await expect(page.getByText("作成しました", { exact: true })).toBeVisible();
  const createdLink = page.getByRole("link", { name: createdName });
  await expect(createdLink).toBeVisible();

  const href = await createdLink.getAttribute("href");
  expect(href).toBeTruthy();
  const projectId = href?.match(/\/projects\/([^/]+)\/tasks/)?.[1];
  expect(projectId).toBeTruthy();

  await page.getByTestId(`edit-project-${projectId}`).click();
  const editModal = page.getByRole("dialog", { name: "プロジェクトを編集" });
  const nameInput = editModal.getByLabel("プロジェクト名");
  await expect(nameInput).toHaveValue(createdName);
  await nameInput.fill(renamedName);
  await editModal.getByRole("button", { name: "保存" }).click();

  await expect(page.getByText("更新しました", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: renamedName })).toBeVisible();
  await expect(page.getByRole("link", { name: createdName, exact: true })).toHaveCount(0);

  await page.getByTestId(`delete-project-${projectId}`).click();
  const confirmModal = page.getByRole("dialog", { name: "プロジェクトを削除しますか？" });
  await confirmModal.getByRole("button", { name: "削除する" }).click();

  await expect(page.getByText("削除しました", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: renamedName })).toHaveCount(0);

  await expect(page.getByRole("heading", { name: "削除済みプロジェクト" })).toBeVisible();
  await expect(page.getByText(renamedName, { exact: true })).toBeVisible();

  await page.getByTestId(`restore-project-${projectId}`).click();

  await expect(page.getByText("復元しました", { exact: true })).toBeVisible();
  // リンクとして（＝生存中の一覧に）戻っていること。
  await expect(page.getByRole("link", { name: renamedName })).toBeVisible();
});
