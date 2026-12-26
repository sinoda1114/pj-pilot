"use server";

/**
 * Gantt画面のドラッグ操作（移動・リサイズ・依存の追加/削除）を扱う Server Actions
 * （M4）。伝播ロジック本体は `lib/scheduling/propagate.ts`（DB非依存の純粋関数）に
 * あり、ここではセッション取得・DB取得・永続化・エラーの戻り値変換だけを行う。
 */

import { revalidatePath } from "next/cache";
import { ActionInputError, assertValidId } from "../../../../lib/actions/input";
import { isValidDateOnly } from "../../../../lib/dates/date-only";
import { requireLogin } from "../../../../lib/auth/authz";
import { ForbiddenError, UnauthorizedError } from "../../../../lib/auth/errors";
import { getSession } from "../../../../lib/auth/session";
import { db } from "../../../../lib/db";
import {
  getActiveProject,
  listAllTasksByProject,
  listDependenciesByProject,
} from "../../../../lib/db/queries";
import { createDependency, deleteDependency } from "../../../../lib/dependencies/service";
import { NotFoundError, ValidationError } from "../../../../lib/errors";
import { toDependencies, toScheduleTasks } from "../../../../lib/scheduling/adapter";
import { persistPropagateResult } from "../../../../lib/scheduling/persist";
import { moveTask, resizeTaskEnd, resizeTaskStart } from "../../../../lib/scheduling/propagate";
import type { DateChange, PropagateResult, TaskChange } from "../../../../lib/scheduling/types";
import { MAX_UNDO_CHANGES } from "../../../../lib/scheduling/undo";
import { recomputeAndPersistAncestorSummaries } from "../../../../lib/tasks/summary";

export type PropagateActionResult =
  { ok: true; result: PropagateResult } | { ok: false; message: string };

export type ActionResult = { ok: true } | { ok: false; message: string };

function toActionError(error: unknown): { ok: false; message: string } | never {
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

/** 100年分。通常のドラッグ操作ではまず到達しない、妥当な範囲の上限。 */
const MAX_DELTA_DAYS = 36500;

const PROPAGATE = {
  move: moveTask,
  resizeStart: resizeTaskStart,
  resizeEnd: resizeTaskEnd,
};

function isValidDateChange({ startDate, endDate }: DateChange): boolean {
  return isValidDateOnly(startDate) && isValidDateOnly(endDate);
}

/** クライアントから送り返された日付の組。値の妥当性は呼び出し側で確かめる。 */
function parseDateChange(value: unknown): DateChange {
  const { startDate, endDate } = (value ?? {}) as Record<string, unknown>;
  if (typeof startDate !== "string" || typeof endDate !== "string") {
    throw new ActionInputError("元に戻す内容が不正です");
  }
  return { startDate, endDate };
}

async function runPropagation(
  rawProjectId: unknown,
  rawTaskId: unknown,
  deltaDays: number,
  bypassSync: boolean,
  kind: keyof typeof PROPAGATE,
): Promise<PropagateActionResult> {
  try {
    requireLogin(await getSession());

    // Server Action は直接呼び出し可能な公開エンドポイントでもあるため、
    // ブラウザのGantt操作という前提を信頼せず、引数がここで壊れていないか検証する。
    // ID を型注釈のまま drizzle に渡すと、オブジェクトを投げられただけで
    // libSQL 層まで到達して未捕捉例外（500）になる（監査で実測）。
    const projectId = assertValidId(rawProjectId, "projectId");
    const taskId = assertValidId(rawTaskId, "taskId");

    // `deltaDays` の検証。`NaN`/`Infinity`/極端な値をそのまま `addDaysToDateOnly` に
    // 渡すと、DBに不正な日付文字列（`NaN-NaN-NaN`等）が書き込まれてしまう。
    if (!Number.isInteger(deltaDays) || Math.abs(deltaDays) > MAX_DELTA_DAYS) {
      throw new ValidationError("移動量が不正です");
    }
    // 決定 D-08（Shift ドラッグで連動を切る）の判断に使う値。truthy 判定で通すと
    // 文字列 `"yes"` でも連動をバイパスできてしまう（`isPinned` と同じ方針で検証）。
    if (typeof bypassSync !== "boolean") {
      throw new ValidationError("連動指定が不正です");
    }

    // 読み取りから書き込みまでを1つのトランザクションにまとめる。分けると、計算の間に
    // 保存された他の人の変更を、古い日付から計算した結果で上書きしてしまう。
    const result = await db.transaction(async (tx) => {
      const project = await getActiveProject(tx, projectId);
      if (!project) {
        throw new NotFoundError("プロジェクトが見つかりません");
      }

      const dbTasks = await listAllTasksByProject(tx, projectId);
      const target = dbTasks.find((t) => t.id === taskId);
      if (!target || target.deletedAt) {
        throw new NotFoundError("タスクが見つかりません");
      }

      const dbDependencies = await listDependenciesByProject(tx, projectId);

      const input = {
        taskId,
        deltaDays,
        tasks: toScheduleTasks(dbTasks),
        dependencies: toDependencies(dbDependencies),
        dependencySyncEnabled: project.dependencySyncEnabled,
        bypassSync,
      };

      const result = PROPAGATE[kind](input);

      // 「終了日 ≧ 開始日」は全 CRUD 経路が守っている不変条件（`lib/tasks/service.ts` の
      // `assertValidDateRange`）。リサイズは片方の端だけを Δ シフトするため、大きく縮める
      // 値を渡すと逆転した日付をそのまま書き込めてしまう（実測: -30 で
      // 2026-08-10〜2026-07-13）。SVAR 側にバー幅の clamp があるため Gantt の UI からは
      // 起こせないが、Server Action は直接呼べる公開エンドポイントなので、
      // `deltaDays` の範囲チェックと同じ趣旨でここでも守る。
      // 逆転データが入ると Gantt の描画と伝播計算が壊れ、フォームは「終了日は開始日以降」
      // で弾くため UI からは直せなくなる。
      // 判定は**操作対象のタスク1件だけ**を見る。
      //
      // 逆転を新たに作れるのはリサイズ（片方の端だけを Δ シフトする）の対象タスクに限られる。
      // 後続タスクは start/end を同じ Δ だけずらすので区間の長さが変わらず、サマリーの
      // 日付は子から導出した結果でしかない。
      //
      // 一方で `result.changes` 全体を見ると、旧バグ等で**既に**逆転している行の巻き添えで
      // 正常な操作まで拒否されてしまう。実測で確認した2パターン:
      //   - 逆転行へ伝播する無関係なタスクのドラッグが全拒否され、逆転行自身の移動も
      //     拒否されるため Gantt から修復できなくなる（/code-review の指摘）
      //   - 逆転した子を1件持つサマリーは、再集計の結果 `before` 正常 → `after` 逆転に
      //     なる（実測: 2026-08-01〜08-20 → 2026-08-13〜07-16）。`/code-review` は
      //     「サマリーは逆転しない」としていたが誤りで、Cursor Bugbot の指摘が正しかった
      // 条件は2つとも必要:
      //   - **操作対象1件だけ**を見る（サマリーや後続の巻き添えを避ける）
      //   - その1件が**新たに**逆転した場合のみ弾く（`before` 正常 → `after` 逆転）
      // 移動は start/end を同じ Δ だけずらす平行移動なので、既に逆転している行を動かしても
      // 逆転を作りも直しもしない。`after` だけを見て弾くと、旧バグ由来の逆転行を Gantt 上で
      // 動かすことすらできなくなる（Cursor Bugbot の指摘。再現を確認した）。
      const targetChange = result.changes.find((change) => change.id === taskId);
      const newlyInverted =
        targetChange !== undefined &&
        targetChange.before.endDate >= targetChange.before.startDate &&
        targetChange.after.endDate < targetChange.after.startDate;
      if (newlyInverted) {
        throw new ValidationError("終了日は開始日以降である必要があります");
      }

      // 9999年より後や100年より前の日付は保存しても読み戻せず、以後そのタスクを編集できなくなる。
      // 既に範囲外の行は、範囲内へ戻す操作を妨げないよう対象にしない。
      const newlyOutOfRange = result.changes.some(
        ({ before, after }) => isValidDateChange(before) && !isValidDateChange(after),
      );
      if (newlyOutOfRange) {
        throw new ValidationError("移動後の日付が扱える範囲を超えます");
      }

      await persistPropagateResult(tx, result);
      return result;
    });

    revalidatePath(`/projects/${projectId}/gantt`);
    revalidatePath(`/projects/${projectId}/tasks`);

    return { ok: true, result };
  } catch (error) {
    return toActionError(error);
  }
}

/** タスクバーの移動確定（決定D-01: ΔはSVARが返す整数の日数をそのまま使う）。 */
export async function moveTaskAction(
  projectId: unknown,
  taskId: unknown,
  deltaDays: number,
  bypassSync: boolean,
): Promise<PropagateActionResult> {
  return runPropagation(projectId, taskId, deltaDays, bypassSync, "move");
}

/** タスクバーのリサイズ確定（終了日のみΔシフト、決定D-01）。 */
export async function resizeTaskEndAction(
  projectId: unknown,
  taskId: unknown,
  deltaDays: number,
  bypassSync: boolean,
): Promise<PropagateActionResult> {
  return runPropagation(projectId, taskId, deltaDays, bypassSync, "resizeEnd");
}

/** タスクバーの左端のリサイズ確定（開始日のみΔシフトし、後続は動かさない）。 */
export async function resizeTaskStartAction(
  projectId: unknown,
  taskId: unknown,
  deltaDays: number,
  bypassSync: boolean,
): Promise<PropagateActionResult> {
  return runPropagation(projectId, taskId, deltaDays, bypassSync, "resizeStart");
}

/**
 * 直前1回の伝播を取り消す（§5.4）。クライアントが保持している伝播結果
 * （`TaskChange[]`）の `before` を書き戻すだけで、再度伝播ロジックを走らせるわけではない
 * （取り消し操作自体が新たな依存連動を引き起こすと直感に反するため）。
 * 現在の日付が `after` と違うタスクが1件でもあれば、その後の変更を上書きしないよう
 * 全体を取り消さない。
 * 日付を戻した後、影響を受けたタスクの祖先サマリーを再計算する。
 */
export async function undoDateChangesAction(
  rawProjectId: unknown,
  changes: unknown,
): Promise<ActionResult> {
  try {
    requireLogin(await getSession());

    const projectId = assertValidId(rawProjectId, "projectId");

    // payload の形をここで固める。以前は配列かどうかも要素の型も見ておらず、
    // 同じ id を並べた巨大な配列を1回 POST するだけで大量の SQL を発行できた
    // （`MAX_UNDO_CHANGES` のコメント参照）。
    if (!Array.isArray(changes)) {
      throw new ActionInputError("元に戻す内容が不正です");
    }
    if (changes.length > MAX_UNDO_CHANGES) {
      throw new ActionInputError("元に戻す内容が多すぎます");
    }
    // 同じ id が並んでいても書き戻す結果は変わらないため、ここで一意化して
    // 「要素数ぶんの UPDATE + 祖先再集計」が増幅しないようにする。
    // 重複があれば最後の1件を採用する（正規の payload に重複は現れない）。
    const normalized = new Map<string, TaskChange>();
    for (const entry of changes) {
      if (typeof entry !== "object" || entry === null) {
        throw new ActionInputError("元に戻す内容が不正です");
      }
      const value = entry as Record<string, unknown>;
      const id = assertValidId(value.id, "changes[].id");
      normalized.set(id, {
        id,
        before: parseDateChange(value.before),
        after: parseDateChange(value.after),
      });
    }
    const uniqueChanges = [...normalized.values()];

    // 日付の確認から書き込みまでを1つのトランザクションにまとめる（runPropagation と同じ理由）。
    await db.transaction(async (tx) => {
      const project = await getActiveProject(tx, projectId);
      if (!project) {
        throw new NotFoundError("プロジェクトが見つかりません");
      }

      // `changes` はクライアントが保持していた値をそのまま送り返してくる。
      // ここで `projectId` に属するタスクかどうかを検証しないと、ログイン済みの
      // 誰もが任意の他プロジェクトのタスクIDを指定して日付を書き換えられてしまう
      // （IDOR）。§4.4(c) の「素の db.select() を書かず lib/db/queries.ts を通す」
      // 規約に沿って取得したタスク一覧と突き合わせる。
      const dbTasks = await listAllTasksByProject(tx, projectId);

      // **先に**削除済みタスクを落とす。`listAllTasksByProject` は削除済みも返すため
      // （伝播が「後続が削除済みか」を見るために必要）、絞らないとゴミ箱の中のタスクの
      // 日付まで書き換わる。一方でドラッグ確定から「元に戻す」を押すまでの間に別の誰かが
      // 1件削除しただけで payload 全体を弾くと、他の正常なタスクまで戻せなくなる。
      //
      // 検証より前に落とすのが要点。順序が逆だと、削除済みタスクのスナップショットが
      // 旧バグ由来の逆転した日付を持っていた場合に payload 全体が弾かれ、「削除済みは
      // 除外して残りは戻す」という意図が働かない（Cursor Bugbot の指摘。実測で確認）。
      const deletedIds = new Set(dbTasks.filter((t) => t.deletedAt !== null).map((t) => t.id));
      const applicable = uniqueChanges.filter((c) => !deletedIds.has(c.id));

      // 残った分を検証する。他プロジェクトの ID・壊れた日付・逆転した日付が1つでもあれば
      // 全体を拒否する（正規の Undo payload には現れない＝改竄とみなす）。
      // 終了日 ≧ 開始日 は全経路で守っている不変条件（`lib/tasks/service.ts` の
      // `assertValidDateRange`）。ここだけ抜けていると逆転した日付を注入され、Gantt の
      // 描画と伝播計算が壊れたうえ、フォームが弾くので UI からは直せなくなる。
      const tasksById = new Map(dbTasks.map((t) => [t.id, t]));
      const isInvalid = applicable.some(
        ({ id, before }) =>
          !tasksById.has(id) || !isValidDateChange(before) || before.endDate < before.startDate,
      );
      if (isInvalid) {
        throw new ValidationError("元に戻す内容が不正です");
      }

      const changedSince = applicable.some(({ id, after }) => {
        const current = tasksById.get(id);
        return current?.startDate !== after.startDate || current?.endDate !== after.endDate;
      });
      if (changedSince) {
        throw new ValidationError("移動の後に日付が変更されたタスクがあるため、元に戻せません");
      }

      await persistPropagateResult(tx, {
        changes: applicable.map(({ id, before, after }) => ({ id, before: after, after: before })),
        skipped: [],
        summaryUpdates: [],
      });

      await recomputeAndPersistAncestorSummaries(
        tx,
        projectId,
        applicable.map(({ id }) => id),
      );
    });

    revalidatePath(`/projects/${projectId}/gantt`);
    revalidatePath(`/projects/${projectId}/tasks`);

    return { ok: true };
  } catch (error) {
    return toActionError(error);
  }
}

export type CreateDependencyActionResult =
  { ok: true; dependencyId: string } | { ok: false; message: string };

/** Gantt上での依存作成（FS固定、決定は`lib/dependencies/service.ts`側で検証済み）。 */
export async function createDependencyAction(
  rawProjectId: unknown,
  rawPredecessorId: unknown,
  rawSuccessorId: unknown,
): Promise<CreateDependencyActionResult> {
  try {
    const session = await getSession();
    requireLogin(session);

    const projectId = assertValidId(rawProjectId, "projectId");
    const predecessorId = assertValidId(rawPredecessorId, "predecessorId");
    const successorId = assertValidId(rawSuccessorId, "successorId");

    const dependency = await createDependency(db, session, projectId, predecessorId, successorId);
    revalidatePath(`/projects/${projectId}/gantt`);
    return { ok: true, dependencyId: dependency.id };
  } catch (error) {
    return toActionError(error);
  }
}

export async function deleteDependencyAction(
  rawProjectId: unknown,
  rawDependencyId: unknown,
): Promise<ActionResult> {
  try {
    const session = await getSession();
    // 認可を最初に通す。DB 照会が先だと、未ログインの相手にも「存在する依存 ID なら
    // 『ログインが必要です』、存在しない ID なら『依存が見つかりません』」と別の
    // メッセージが返り、ID の存在オラクルになる（監査で実測）。同ファイルの
    // `undoDateChangesAction` や tasks の `updateTaskAction` と方針を揃える。
    requireLogin(session);

    const projectId = assertValidId(rawProjectId, "projectId");
    const dependencyId = assertValidId(rawDependencyId, "dependencyId");

    // PJ の生存も確認する。ここだけ `getActiveProject` を通していなかったため、
    // owner が論理削除した PJ（決定 D-05 で 30 日保持）に対してもログイン済みなら
    // 誰でも成功し、依存レコードを**物理削除**できた（監査で実測）。
    // `task_dependencies` に論理削除は無い（決定 D-06）ので不可逆になる。
    // 他の全アクションと条件を揃える。
    const project = await getActiveProject(db, projectId);
    if (!project) {
      throw new NotFoundError("プロジェクトが見つかりません");
    }

    // `dependencyId` が本当にこの `projectId` に属するかを検証してから削除する。
    // `lib/dependencies/service.ts` の `deleteDependency` は `dependencyId` だけで
    // 削除できる既存実装（決定D-15と同様、依存の削除も全ログインユーザーに
    // 開いている）だが、Server Action は直接呼び出し可能な公開エンドポイントで
    // もあるため、ログイン済みの誰もが無関係な他プロジェクトの `dependencyId` を
    // 渡して削除できてしまう（Cursor Bugbot指摘、undoで直したIDORと同種）。
    const projectDependencies = await listDependenciesByProject(db, projectId);
    if (!projectDependencies.some((d) => d.id === dependencyId)) {
      throw new NotFoundError("依存が見つかりません");
    }

    await deleteDependency(db, session, dependencyId);
    revalidatePath(`/projects/${projectId}/gantt`);
    return { ok: true };
  } catch (error) {
    return toActionError(error);
  }
}
