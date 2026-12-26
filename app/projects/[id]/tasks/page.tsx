import { notFound } from "next/navigation";
import { requireLogin } from "../../../../lib/auth/authz";
import { getSession } from "../../../../lib/auth/session";
import { db } from "../../../../lib/db";
import { getActiveProject } from "../../../../lib/db/queries";
import { NotFoundError } from "../../../../lib/errors";
import { listAssigneesByTaskId } from "../../../../lib/tasks/assignees";
import { listTasks } from "../../../../lib/tasks/service";
import { TasksPageClient } from "./TasksPageClient";

export default async function ProjectTasksPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await params;
  const session = await getSession();
  // 認可を最初に通す。照会が先だと、未ログインでもプロジェクト ID が実在するかを判別できてしまう。
  requireLogin(session);

  const project = await getActiveProject(db, projectId);
  if (!project) {
    notFound();
  }

  let taskList: Awaited<ReturnType<typeof listTasks>>;
  try {
    taskList = await listTasks(db, session, projectId);
  } catch (error) {
    if (error instanceof NotFoundError) {
      notFound();
    }
    throw error;
  }

  const assigneesByTaskId = await listAssigneesByTaskId(db, session, projectId);

  return (
    <TasksPageClient projectId={projectId} tasks={taskList} assigneesByTaskId={assigneesByTaskId} />
  );
}
