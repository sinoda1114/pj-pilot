/** 閲覧は全ログインユーザーに開いているため、プロジェクトの絞り込みは行わない（決定 D-08）。 */

import type { LibSQLDatabase } from "drizzle-orm/libsql";
import { requireLogin } from "../auth/authz";
import type { AuthSession } from "../auth/types";
import type { BoardStatus } from "../board/service";
import { listActiveProjects, listAllActiveTaskTypeTasks } from "../db/queries";
import type * as schema from "../db/schema";
import {
  computeProjectProgress,
  countByStatus,
  findOverdueTasks,
  type DashboardTask,
  type ProjectProgress,
} from "./metrics";

export interface OverdueTaskRow {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  status: BoardStatus;
  endDate: string;
}

export interface DashboardData {
  statusCounts: Record<BoardStatus, number>;
  overdueTasks: OverdueTaskRow[];
  projectProgress: ProjectProgress[];
}

/**
 * `today` を引数で受け取るのは、Vercel が UTC で動くため（決定 P2-08）と、
 * テストで日付を固定するため。
 */
export async function getDashboardData(
  db: LibSQLDatabase<typeof schema>,
  session: AuthSession | null,
  today: string,
): Promise<DashboardData> {
  requireLogin(session);

  const [projectRows, taskRows] = await Promise.all([
    listActiveProjects(db),
    listAllActiveTaskTypeTasks(db),
  ]);

  const projectNameById = new Map(projectRows.map((project) => [project.id, project.name]));

  const dashboardTasks: DashboardTask[] = taskRows.map((task) => ({
    id: task.id,
    projectId: task.projectId,
    title: task.title,
    status: task.status,
    type: task.type,
    endDate: task.endDate,
  }));

  return {
    statusCounts: countByStatus(dashboardTasks),
    overdueTasks: findOverdueTasks(dashboardTasks, today).map((task) => ({
      id: task.id,
      projectId: task.projectId,
      projectName: projectNameById.get(task.projectId) ?? "",
      title: task.title,
      status: task.status,
      endDate: task.endDate,
    })),
    projectProgress: computeProjectProgress(
      projectRows.map((project) => ({ id: project.id, name: project.name })),
      dashboardTasks,
    ),
  };
}
