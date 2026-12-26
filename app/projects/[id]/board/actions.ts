"use server";

import { revalidatePath } from "next/cache";
import { ActionInputError, assertValidId } from "../../../../lib/actions/input";
import { requireLogin } from "../../../../lib/auth/authz";
import { ForbiddenError, UnauthorizedError } from "../../../../lib/auth/errors";
import { getSession } from "../../../../lib/auth/session";
import { moveTaskOnBoard } from "../../../../lib/board/service";
import { isBoardStatus } from "../../../../lib/board/status";
import { db } from "../../../../lib/db";
import { NotFoundError, ValidationError } from "../../../../lib/errors";

export type ActionResult = { ok: true } | { ok: false; message: string };

function isDomainError(error: unknown): error is Error {
  return (
    error instanceof UnauthorizedError ||
    error instanceof ForbiddenError ||
    error instanceof NotFoundError ||
    error instanceof ValidationError ||
    error instanceof ActionInputError
  );
}

function toFailure(error: unknown): ActionResult {
  if (isDomainError(error)) {
    return { ok: false, message: error.message };
  }
  throw error;
}

/** `taskId` が `projectId` に属するかは service 層で検証する。ここでは形だけを確かめる。 */
export async function moveTaskOnBoardAction(
  rawProjectId: unknown,
  rawTaskId: unknown,
  toStatus: unknown,
  toIndex: unknown,
): Promise<ActionResult> {
  const session = await getSession();

  try {
    requireLogin(session);
    const projectId = assertValidId(rawProjectId, "projectId");
    const taskId = assertValidId(rawTaskId, "taskId");
    if (!isBoardStatus(toStatus)) {
      throw new ActionInputError("ステータスの値が不正です");
    }
    if (typeof toIndex !== "number" || !Number.isInteger(toIndex) || toIndex < 0) {
      throw new ActionInputError("移動先の位置が不正です");
    }

    await moveTaskOnBoard(db, session, projectId, taskId, toStatus, toIndex);

    revalidatePath(`/projects/${projectId}/board`);
    revalidatePath(`/projects/${projectId}/tasks`);
    return { ok: true };
  } catch (error) {
    return toFailure(error);
  }
}
