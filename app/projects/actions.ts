"use server";

import { revalidatePath } from "next/cache";
import { ActionInputError, assertValidId, assertValidText } from "../../lib/actions/input";
import { requireLogin } from "../../lib/auth/authz";
import { ForbiddenError, UnauthorizedError } from "../../lib/auth/errors";
import { getSession } from "../../lib/auth/session";
import { db } from "../../lib/db";
import { NotFoundError, ValidationError } from "../../lib/errors";
import {
  PROJECT_DESCRIPTION_MAX_LENGTH as DESCRIPTION_MAX_LENGTH,
  PROJECT_NAME_MAX_LENGTH as NAME_MAX_LENGTH,
} from "../../lib/projects/constants";
import {
  createProject,
  deleteProject,
  restoreProject,
  updateProject,
  type UpdateProjectInput,
} from "../../lib/projects/service";

export type ActionResult = { ok: true } | { ok: false; message: string };

function toActionResult(error: unknown): ActionResult {
  if (
    error instanceof UnauthorizedError ||
    error instanceof ForbiddenError ||
    error instanceof NotFoundError ||
    error instanceof ValidationError ||
    error instanceof ActionInputError
  ) {
    return { ok: false, message: error.message };
  }
  throw error;
}

export interface CreateProjectActionInput {
  name: string;
  description?: string;
}

/**
 * `requireLogin()` の後、`try` の中で呼ぶこと。外で例外になると、未ログインの相手でも
 * `{ ok: false }` ではなく 500 を起こせる。
 */
function normalizeProjectInput(input: unknown): { name?: string; description?: string | null } {
  if (typeof input !== "object" || input === null) {
    throw new ActionInputError("不正な入力です");
  }
  const value = input as Record<string, unknown>;
  const normalized: { name?: string; description?: string | null } = {};

  if (value.name !== undefined) {
    normalized.name = assertValidText(value.name, {
      label: "プロジェクト名",
      maxLength: NAME_MAX_LENGTH,
      required: true,
    });
  }

  if (value.description !== undefined) {
    normalized.description =
      value.description === null
        ? null
        : assertValidText(value.description, {
            label: "説明",
            maxLength: DESCRIPTION_MAX_LENGTH,
            required: false,
          }) || null;
  }

  return normalized;
}

export async function createProjectAction(input: unknown): Promise<ActionResult> {
  try {
    // 認可を最初に通す。検証や照会が先だと、未ログインの相手が例外の形やメッセージの違いから
    // 内部の状態を推測できてしまう。
    const session = await getSession();
    requireLogin(session);

    const { name, description } = normalizeProjectInput(input);
    if (name === undefined) {
      throw new ActionInputError("プロジェクト名を入力してください");
    }

    await createProject(db, session, { name, description: description ?? undefined });
  } catch (error) {
    return toActionResult(error);
  }

  revalidatePath("/projects");
  return { ok: true };
}

export interface UpdateProjectActionInput {
  name?: string;
  description?: string | null;
  dependencySyncEnabled?: boolean;
}

export async function updateProjectAction(
  projectId: unknown,
  input: unknown,
): Promise<ActionResult> {
  let validProjectId: string;
  try {
    const session = await getSession();
    requireLogin(session);

    validProjectId = assertValidId(projectId, "projectId");

    const updates: UpdateProjectInput = {};
    const { name, description } = normalizeProjectInput(input);
    if (name !== undefined) {
      updates.name = name;
    }
    if (description !== undefined) {
      updates.description = description;
    }

    const value = input as Record<string, unknown>;
    if (value.dependencySyncEnabled !== undefined) {
      if (typeof value.dependencySyncEnabled !== "boolean") {
        throw new ActionInputError("依存連動の指定が不正です");
      }
      updates.dependencySyncEnabled = value.dependencySyncEnabled;
    }

    await updateProject(db, session, validProjectId, updates);
  } catch (error) {
    return toActionResult(error);
  }

  revalidatePath("/projects");
  // タスク/Gantt/ゴミ箱/設定の各タブが共有するレイアウト（ヘッダーのPJ名）もまとめて再検証する。
  revalidatePath(`/projects/${validProjectId}`, "layout");
  return { ok: true };
}

export async function deleteProjectAction(projectId: unknown): Promise<ActionResult> {
  let validProjectId: string;
  try {
    const session = await getSession();
    requireLogin(session);

    validProjectId = assertValidId(projectId, "projectId");
    await deleteProject(db, session, validProjectId);
  } catch (error) {
    return toActionResult(error);
  }

  revalidatePath("/projects");
  revalidatePath(`/projects/${validProjectId}`, "layout");
  return { ok: true };
}

/**
 * ゴミ箱から論理削除済みのプロジェクトを戻す（Issue #65）。
 *
 * 決定 D-15 に合わせて owner 限定。判定は `restoreProject` が行うので、ここでは
 * 認可の入口（`requireLogin`）と ID の形だけを見る。
 */
export async function restoreProjectAction(projectId: unknown): Promise<ActionResult> {
  let validProjectId: string;
  try {
    const session = await getSession();
    requireLogin(session);

    validProjectId = assertValidId(projectId, "projectId");
    await restoreProject(db, session, validProjectId);
  } catch (error) {
    return toActionResult(error);
  }

  revalidatePath("/projects");
  revalidatePath(`/projects/${validProjectId}`, "layout");
  return { ok: true };
}
