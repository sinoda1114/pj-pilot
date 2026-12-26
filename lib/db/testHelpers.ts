/**
 * `project_members.userId` は `user.id` への外部キー制約を持つため、ダミーの userId を使う
 * テストでは、対応する `user` 行を先に作っておく。
 */
import type { DbHandle } from "./client";
import { user } from "./schema";

export async function insertTestUsers(db: DbHandle["db"], userIds: string[]): Promise<void> {
  if (userIds.length === 0) {
    return;
  }
  await db.insert(user).values(userIds.map((id) => ({ id, name: id, email: `${id}@example.com` })));
}
