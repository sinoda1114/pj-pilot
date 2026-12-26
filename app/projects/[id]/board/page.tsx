import { notFound } from "next/navigation";
import { requireLogin } from "../../../../lib/auth/authz";
import { getSession } from "../../../../lib/auth/session";
import { listBoardTasks } from "../../../../lib/board/service";
import { db } from "../../../../lib/db";
import { getActiveProject } from "../../../../lib/db/queries";
import { NotFoundError } from "../../../../lib/errors";
import { listAssigneesByTaskId } from "../../../../lib/tasks/assignees";
import { BoardClient } from "./BoardClient";

export default async function ProjectBoardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await params;
  const session = await getSession();
  // 認可を最初に通す。照会が先だと、未ログインでもプロジェクト ID が実在するかを判別できてしまう。
  requireLogin(session);

  const project = await getActiveProject(db, projectId);
  if (!project) {
    notFound();
  }

  let boardTasks: Awaited<ReturnType<typeof listBoardTasks>>;
  try {
    boardTasks = await listBoardTasks(db, session, projectId);
  } catch (error) {
    if (error instanceof NotFoundError) {
      notFound();
    }
    throw error;
  }

  const assigneesByTaskId = await listAssigneesByTaskId(db, session, projectId);

  return (
    <BoardClient projectId={projectId} tasks={boardTasks} assigneesByTaskId={assigneesByTaskId} />
  );
}
