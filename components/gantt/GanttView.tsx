"use client";

/**
 * SVAR Gantt の実体（M3 #20 / M4 ドラッグ連動）。
 *
 * `GanttLoader.tsx` から `next/dynamic(..., { ssr: false })` 経由でのみ読み込まれる
 * 前提（§2.4）。DOM の実寸を測ってレイアウトするため、直接 import すると
 * ハイドレーション不整合やビルドエラーになる。
 *
 * ドラッグ移動・リサイズ・依存の作成/削除は SVAR の標準インタラクションをそのまま
 * 使い（`readonly` を渡さない）、`api.intercept(...)` で確定イベントを捕捉して
 * サーバへ反映する（§2.3）。実際のイベント形状は実機で検証済み（M4着手時）:
 *   - `update-task`: `task.start` と `task.end` の両方があれば移動、片方だけなら
 *     その端のリサイズ。
 *     `task.start`/`task.end` の値自体は変更前のスナップショットのままで
 *     信用できないため、`diff`（整数の日数）だけを Δ として使う。
 *   - `add-link`/`delete-link`: `inProgress` は無く、確定時に1回だけ発火する。
 */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Button, Center, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import {
  Gantt,
  Willow,
  type IApi,
  type IColumnConfig,
  type IScaleConfig,
  type IZoomConfig,
} from "@svar-ui/react-gantt";
import "@svar-ui/react-gantt/all.css";
import {
  createDependencyAction,
  deleteDependencyAction,
  moveTaskAction,
  resizeTaskEndAction,
  resizeTaskStartAction,
  undoDateChangesAction,
} from "../../app/projects/[id]/gantt/actions";
import { callAction } from "../../lib/actions/call";
import type { SkipReason, TaskChange } from "../../lib/scheduling/types";
import { MAX_UNDO_CHANGES } from "../../lib/scheduling/undo";
import {
  fromGanttEndDate,
  fromGanttStartDate,
  toGanttEndDate,
  toGanttLinks,
  toGanttStartDate,
  toGanttTasks,
  type DbDependencyLike,
  type DbTaskLike,
} from "../../lib/gantt/transform";
import classes from "./GanttView.module.css";

export interface GanttViewProps {
  projectId: string;
  tasks: DbTaskLike[];
  dependencies: DbDependencyLike[];
}

/**
 * 列はタスク名・開始日・終了日・進捗の最低限（要件どおり）。
 *
 * `start`/`end` はどちらも SVAR 内部表現（`end` は排他）の `Date` が来るため、
 * `fromGanttStartDate`/`fromGanttEndDate`（§9 S-1 で確定済みの変換）を通して
 * DB の `date-only` 表記に戻して表示する。素の `end` をそのまま表示すると、
 * DB の `end_date`（終了日を含む）より 1 日先の日付が画面に出てしまう。
 *
 * `template` は列幅の自動計算時などに SVAR 内部から実データ以外の値
 * （`Date` でない値）で呼ばれることがある（実機確認済み）ため、`Date`
 * かどうかを確認してから変換する。
 */
const columns: IColumnConfig[] = [
  { id: "text", header: "タスク名", flexgrow: 2, resize: true },
  {
    id: "start",
    header: "開始日",
    align: "center",
    width: 110,
    resize: true,
    template: (value: unknown) => (value instanceof Date ? fromGanttStartDate(value) : ""),
  },
  {
    id: "end",
    header: "終了日",
    align: "center",
    width: 110,
    resize: true,
    template: (value: unknown) => (value instanceof Date ? fromGanttEndDate(value) : ""),
  },
  {
    id: "progress",
    header: "進捗",
    align: "center",
    width: 80,
    resize: true,
    template: (value: unknown) => (typeof value === "number" ? `${value}%` : ""),
  },
];

/**
 * M6 #33: チャート上部のスケールヘッダー（月・日）のロケール対応。
 *
 * SVAR本体・`@svar-ui/gantt-locales` はUIチェイン（ツールバー・右クリックメニュー・
 * 標準タスクエディタ）文言の翻訳辞書のみを提供しており、この画面では標準
 * エディタ等を使っていないため対象外（本体は`en`/`cn`のみで`ja`も無い）。
 * スケールヘッダーの月表示はSVAR既定では英語（"July 2026"）になる
 * （実機のスクリーンショットで確認済み）ため、`format` に関数を渡して
 * 自前で日本語表記に変換する（`IScaleConfig.format` は文字列トークンか
 * 関数のどちらかを受け付け、関数を渡すとSVAR側のトークン解釈を経由せず
 * 自分で完全に文字列を制御できる）。
 *
 * ズーム（`zoom` #33）用に「月単位（縮小）」「日単位（既定）」の2段階を
 * 用意する。`ZOOM_LEVELS` の各レベルは独立した `scales` を持てるため、
 * どちらのレベルでも英語に戻らず日本語表記を維持できる。
 */
const DAY_LEVEL_SCALES: IScaleConfig[] = [
  {
    unit: "month",
    step: 1,
    format: (date: Date) => `${date.getFullYear()}年${date.getMonth() + 1}月`,
  },
  { unit: "day", step: 1, format: (date: Date) => `${date.getDate()}` },
];

const MONTH_LEVEL_SCALES: IScaleConfig[] = [
  { unit: "year", step: 1, format: (date: Date) => `${date.getFullYear()}年` },
  { unit: "month", step: 1, format: (date: Date) => `${date.getMonth() + 1}月` },
];

/**
 * Ctrl/Cmd+ホイールで切り替わるズームの段階。SVAR は縮小で前の要素、拡大で次の要素へ
 * 進むため、広い範囲を見渡す段階から順に並べる。
 */
const ZOOM_LEVELS = [
  { minCellWidth: 32, maxCellWidth: 60, scales: MONTH_LEVEL_SCALES },
  { minCellWidth: 60, maxCellWidth: 200, scales: DAY_LEVEL_SCALES },
] satisfies IZoomConfig["levels"];

/** 利用者が変えた表示の状態。SVAR はデータを渡し直すと初期値に戻すため、こちらで覚える。 */
interface GanttViewState {
  closedIds: ReadonlySet<string>;
  zoomLevel: number;
  cellWidth: number;
}

const INITIAL_VIEW: GanttViewState = {
  closedIds: new Set(),
  zoomLevel: ZOOM_LEVELS.findIndex((level) => level.scales === DAY_LEVEL_SCALES),
  cellWidth: 100,
};

const SKIP_REASON_LABEL: Record<SkipReason, string> = {
  pinned: "ピン留めのため",
  deleted: "削除済みのため",
  // サマリーは子から日付が決まるので伝播で動かさず、そこで枝を打ち切る（Issue #50）。
  summary: "サマリーのため",
};

/** この画面で使えるキー。SVAR の削除・複製・貼り付けは DB に反映されないため止める。 */
const ALLOWED_HOTKEYS = new Set(["arrowup", "arrowdown"]);

/** 確定待ちの移動があるタスクの、最後に保存できている期間。 */
interface PendingMove {
  count: number;
  saved: { start: Date; end: Date };
}

/**
 * `rootId` の子孫の id を返す（`rootId` 自身は含まない）。
 *
 * サマリーのドラッグを拒否したあと、SVAR が一緒に動かした子孫のバー位置も
 * 戻すために使う。壊れた `parentId`（循環）でも無限ループしないよう `visited` で防ぐ。
 */
function descendantIdsOf(rows: DbTaskLike[], rootId: string): string[] {
  const childrenOf = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.parentId) {
      continue;
    }
    childrenOf.set(row.parentId, [...(childrenOf.get(row.parentId) ?? []), row.id]);
  }

  const ids: string[] = [];
  const visited = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const childId of childrenOf.get(current) ?? []) {
      if (visited.has(childId)) {
        continue;
      }
      visited.add(childId);
      ids.push(childId);
      queue.push(childId);
    }
  }
  return ids;
}

export function GanttView({ projectId, tasks, dependencies }: GanttViewProps) {
  const [view, setView] = useState(INITIAL_VIEW);
  // 表示の状態は、データが変わったときにだけ SVAR へ渡す。操作のたびに渡すと、
  // SVAR が初期化し直して列の並べ替えや選択が消える。
  const [input, setInput] = useState({ tasks, dependencies, view });
  if (tasks !== input.tasks || dependencies !== input.dependencies) {
    setInput({ tasks, dependencies, view });
  }

  return <GanttChart projectId={projectId} {...input} onViewChange={setView} />;
}

const GanttChart = memo(function GanttChart({
  projectId,
  tasks,
  dependencies,
  view,
  onViewChange,
}: GanttViewProps & {
  view: GanttViewState;
  onViewChange: (update: (current: GanttViewState) => GanttViewState) => void;
}) {
  // Server Component から渡された初期データを保持しつつ、ドラッグ確定後の
  // サーバ確定結果は `api.exec("update-task", ...)` で SVAR 内部状態に直接
  // 反映する（`revalidatePath` によるページ全体の再取得だけに頼ると、
  // Gantt のスクロール位置や選択状態が毎回リセットされてしまうため）。
  const apiRef = useRef<IApi | null>(null);
  // `update-task` の intercept は `void applyDragChange(...)` で非同期に投げっぱなしに
  // すると、1回目のドラッグのサーバ確定（DB読み書き）が終わる前に2回目のドラッグが
  // 割り込み、2回目が「1回目の変更前」の古いDB状態を基に伝播を計算してしまう
  // （Cursor Bugbot指摘）。このPromiseチェーンで直列化し、常に前の確定が完了して
  // から次のドラッグのサーバ処理を始めるようにする。
  const dragQueueRef = useRef<Promise<void>>(Promise.resolve());
  // 移動を重ねると「直前の値」は未保存の値になるため、巻き戻し先を別に持つ。
  const pendingMovesRef = useRef(new Map<string, PendingMove>());
  // Shift ドラッグで一時的に連動を切る（決定D-08）。SVAR の update-task イベントには
  // 修飾キーが含まれないため、ドラッグを確定させるイベントから読む。keydown/keyup で
  // 追うと、別のタブで Shift を離したときに押したままの扱いになる。
  const shiftPressedRef = useRef(false);

  useEffect(() => {
    const onRelease = (e: MouseEvent | TouchEvent) => {
      shiftPressedRef.current = e.shiftKey;
    };
    // SVAR も同じイベントで確定するため、先に読めるよう capture で受ける。
    window.addEventListener("mouseup", onRelease, true);
    window.addEventListener("touchend", onRelease, true);
    return () => {
      window.removeEventListener("mouseup", onRelease, true);
      window.removeEventListener("touchend", onRelease, true);
    };
  }, []);

  // `api.intercept(...)` は `init` コールバック内で1回だけ登録され、そのクロージャは
  // **初回レンダー時の値で固定される**（`@svar-ui/react-gantt` の dist を読んで確認）。
  // サマリードラッグの巻き戻しで `tasks` を直接参照すると、ページ読み込み後に子を
  // ドラッグして確定させた変更が無かったことにされ、まさに防ごうとしている
  // 「画面と DB の食い違い」を自分で作ってしまう（/code-review の指摘）。ref で最新を渡す。
  // 代入をレンダー中ではなく `useEffect` で行うのは `react-hooks/refs` に従うため。
  // ref を読むのはドラッグ操作のハンドラ内（コミット後・ユーザー操作時）だけなので、
  // 反映が1フレーム遅れても実害はない。
  const tasksRef = useRef(tasks);
  useEffect(() => {
    tasksRef.current = tasks;
  }, [tasks]);

  // ドラッグ確定・Undoともこの1本のキューを経由させる。Undoだけ`dragQueueRef`を
  // 経由せず直接実行すると、キュー内で確定待ちのドラッグより先にUndoがDBの日付を
  // 書き換えてしまい、その後に実行される古いドラッグの結果で上書きされる
  // （またはその逆）競合が起こる（Cursor Bugbot指摘）。
  function enqueue(task: () => Promise<void>) {
    dragQueueRef.current = dragQueueRef.current.then(task).catch(() => {});
  }

  /** サーバで確定した期間を画面に反映し、確定待ちの移動の巻き戻し先も更新する。 */
  function applySavedDates(api: IApi, id: string, dates: { startDate: string; endDate: string }) {
    const saved = { start: toGanttStartDate(dates.startDate), end: toGanttEndDate(dates.endDate) };
    const pending = pendingMovesRef.current.get(id);
    if (pending) {
      pendingMovesRef.current.set(id, { ...pending, saved });
    }
    api.exec("update-task", { id, task: saved, skipUndo: true });
  }

  // 引数の `changes` はそのトースト（ドラッグ1回ぶん）の変更内容をクロージャで
  // 直接受け取る。以前は共有の `pendingUndoRef`（最新1件のみ保持）を参照していたため、
  // 複数のトーストが並んでいるときに古いトーストの「元に戻す」を押しても常に
  // 最新のドラッグが取り消されてしまっていた（Cursor Bugbot指摘）。
  async function handleUndo(changes: TaskChange[]) {
    const result = await callAction(() => undoDateChangesAction(projectId, changes));
    if (!result.ok) {
      notifications.show({ color: "red", title: "元に戻せませんでした", message: result.message });
      return;
    }

    const api = apiRef.current;
    if (api) {
      for (const change of changes) {
        applySavedDates(api, change.id, change.before);
      }
    }
    notifications.show({ color: "green", title: "元に戻しました", message: "" });
  }

  async function applyDragChange(
    taskId: string,
    deltaDays: number,
    action: typeof moveTaskAction,
    bypassSync: boolean,
  ) {
    const result = await callAction(() => action(projectId, taskId, deltaDays, bypassSync));

    const api = apiRef.current;
    const pending = pendingMovesRef.current.get(taskId);
    if (pending && pending.count > 1) {
      pendingMovesRef.current.set(taskId, { ...pending, count: pending.count - 1 });
    } else {
      pendingMovesRef.current.delete(taskId);
    }

    if (!result.ok) {
      notifications.show({ color: "red", title: "移動に失敗しました", message: result.message });
      // SVAR 側は楽観的に更新済みのため、最後に保存できている期間へ戻す。
      if (api && pending) {
        api.exec("update-task", { id: taskId, task: pending.saved, skipUndo: true });
      }
      return;
    }

    if (api) {
      for (const change of result.result.changes) {
        applySavedDates(api, change.id, change.after);
      }
      for (const summary of result.result.summaryUpdates) {
        api.exec("update-task", {
          id: summary.id,
          task: { progress: summary.progress },
          skipUndo: true,
        });
      }
    }

    const changes = result.result.changes;
    const canUndo = changes.length <= MAX_UNDO_CHANGES;
    const skippedBySameReason = new Map<string, number>();
    for (const skip of result.result.skipped) {
      skippedBySameReason.set(skip.reason, (skippedBySameReason.get(skip.reason) ?? 0) + 1);
    }
    const skippedLines = [...skippedBySameReason.entries()].map(
      ([reason, count]) =>
        `${count}件は${SKIP_REASON_LABEL[reason as SkipReason]}移動しませんでした`,
    );

    notifications.show({
      color: "blue",
      title: `${changes.length}件のタスクを移動しました`,
      autoClose: 8000,
      message: (
        <Stack gap="xs">
          {skippedLines.map((line) => (
            <Text key={line} size="sm">
              {line}
            </Text>
          ))}
          {canUndo ? (
            <Button size="xs" variant="light" onClick={() => enqueue(() => handleUndo(changes))}>
              元に戻す
            </Button>
          ) : (
            <Text size="sm">件数が多いため、元に戻せません</Text>
          )}
        </Stack>
      ),
    });
  }

  async function applyAddLink(predecessorId: string, successorId: string) {
    const result = await callAction(() =>
      createDependencyAction(projectId, predecessorId, successorId),
    );
    if (!result.ok) {
      notifications.show({
        color: "red",
        title: "依存の作成に失敗しました",
        message: result.message,
      });
      return;
    }
    // `id` を明示的に渡さないと SVAR が独自のIDを割り当ててしまい、後で
    // その依存を削除しようとした際に `delete-link` が渡すIDがDBの実際の
    // `dependencyId`（cuid2）と一致せず、削除に失敗する（Cursor Bugbot指摘）。
    apiRef.current?.exec("add-link", {
      id: result.dependencyId,
      link: { source: predecessorId, target: successorId, type: "e2s" },
    });
  }

  async function applyDeleteLink(dependencyId: string) {
    const result = await callAction(() => deleteDependencyAction(projectId, dependencyId));
    if (!result.ok) {
      notifications.show({
        color: "red",
        title: "依存の削除に失敗しました",
        message: result.message,
      });
      return;
    }
    apiRef.current?.exec("delete-link", { id: dependencyId });
  }

  // SVAR は `open` が明示的に `true` のノードしか子を展開しない（`gantt-store` の
  // ツリー実装を実測で確認）。`toGanttTasks` は DB↔SVAR の日付/ID変換のみを担う層
  // のため `open` は持たず、既定では階層がすべて折りたたまれてしまう。
  // そのため、利用者が折りたたんだもの以外をこのビュー層で展開状態にする。
  // ただし子を持たないタスクにまで `open: true` を付けると、SVAR 内部のツリー展開処理
  // （子が無いノードの `data` は `null` のまま）が `null.forEach` で例外を投げて
  // 画面がクラッシュする（実機確認済み）。
  // 実際に子を持つタスク（他タスクの `parentId` として参照されている ID）だけに絞る。
  // M5 #30: ピン留めの視覚表現。グリッド列の `template` にはSVAR内部で正規化された
  // 行データが渡ってきて、`isPinned` のようなカスタムフィールドが残っていない
  // （実機確認済み。テキストの頭に📌を付ける表示にならなかった）。
  // そのため、SVARへ渡す前の `text` フィールド自体に絵文字を埋め込む（`open` と
  // 同じく、このビュー層で SVAR 渡し用のタスクデータを加工する既存の方式）。
  const ganttTasks = useMemo(() => {
    const parentIds = new Set(tasks.map((task) => task.parentId).filter((id) => id !== null));
    return toGanttTasks(tasks).map((task) => {
      const withOpen =
        parentIds.has(task.id) && !view.closedIds.has(task.id) ? { ...task, open: true } : task;
      return task.isPinned ? { ...withOpen, text: `📌 ${withOpen.text}` } : withOpen;
    });
  }, [tasks, view.closedIds]);
  const ganttLinks = useMemo(() => toGanttLinks(dependencies), [dependencies]);
  const zoom = useMemo<IZoomConfig>(
    () => ({ levels: ZOOM_LEVELS, level: view.zoomLevel }),
    [view.zoomLevel],
  );

  if (tasks.length === 0) {
    return (
      <Center h={200} style={{ border: "1px solid var(--mantine-color-default-border)" }}>
        <Text c="dimmed">タスクがまだ登録されていません。</Text>
      </Center>
    );
  }

  // `Gantt` 自体はバー/依存線の配色に使う `--wx-gantt-*` 系 CSS 変数を持たない
  // （`all.css` の `.wx-willow-theme` セレクタでのみ定義される）。`Willow` で
  // 包まずに `all.css` だけを読み込むと、CSS 変数が未定義のままバーが透明になり
  // 何も描画されない（実機確認済み）。
  //
  // M6 #35: スマートフォン幅（実測375px）では、グリッド列（開始日/終了日/進捗の
  // 固定幅合計300px超）がGanttコンテナの横幅に収まりきらず、SVAR内部が
  // `.wx-table-container` に `flex: 0 0 calc(100% - 4px)` を割り当てて
  // グリッド側がほぼ全幅を占有し、チャート側（`.wx-chart`）が `width: 0` に
  // 潰れてバー・タイムラインが一切見えなくなる不具合を実機で確認した。
  // 外側にこの `minWidth` + `overflowX: auto` のラッパーを挟むことで、
  // SVAR内部には常に十分な幅（グリッド+チャート）を確保させ、収まらない
  // 場合はページではなくこのGantt部分だけが横スクロールするようにする。
  return (
    <div className={classes.gantt} style={{ overflowX: "auto" }}>
      <div style={{ minWidth: 700 }}>
        <Willow>
          <Gantt
            tasks={ganttTasks}
            links={ganttLinks}
            columns={columns}
            scales={ZOOM_LEVELS[view.zoomLevel]!.scales}
            cellWidth={view.cellWidth}
            zoom={zoom}
            init={(api) => {
              apiRef.current = api;

              api.on("zoom-scale", () => {
                const state = api.getState();
                onViewChange((current) => ({
                  ...current,
                  zoomLevel: state.zoom?.level ?? current.zoomLevel,
                  cellWidth: state.cellWidth ?? current.cellWidth,
                }));
              });

              api.on("open-task", ({ id, mode }) => {
                onViewChange((current) => {
                  const closedIds = new Set(current.closedIds);
                  if (mode) {
                    closedIds.delete(String(id));
                  } else {
                    closedIds.add(String(id));
                  }
                  return { ...current, closedIds };
                });
              });

              api.intercept("hotkey", (ev) => ALLOWED_HOTKEYS.has(ev.key));

              // 行の並び順は保存できないため、行のドラッグを止める。
              api.intercept("move-task", () => false);
              api.intercept("drag-task", (ev) => ev.top === undefined);

              api.intercept("update-task", (ev) => {
                const diff = ev.diff;
                if (typeof diff !== "number" || diff === 0) {
                  return true;
                }

                // サマリーのバーはドラッグさせない（Issue #50）。
                // SVAR はサマリー行のバー（`.wx-bar.wx-summary`）も通常どおりドラッグ
                // できてしまうが、サマリーの日付は子から導出するのが正（決定 D-11）。
                // 動かすと子が取り残されて日付が乖離し、あとで子を1日でも動かした
                // 瞬間に再集計が走って**利用者が触っていない行が勝手に元へ戻る**
                // （実機で再現を確認した）。
                //
                // マイルストーンは対象外。子から日付を導出する仕組みが無いため、
                // ここで止めると Gantt から日付を変える手段が無くなってしまう。
                //
                // **`false` を返すだけでは足りない。** SVAR はドラッグ中にバーの座標を
                // 既に書き換えており（サマリーの場合は子孫のバーも一緒に動く）、拒否しても
                // 視覚位置が戻らず画面と DB が食い違う（実測: 100px ずれたまま）。
                // サーバ確定失敗時と同じ手順で、サマリー自身と全子孫の位置を明示的に戻す。
                //
                // 戻す値は `api.getTask` から取る。`intercept` 時点では今回のドラッグが
                // まだ内部状態に適用されていない（下の `before` と同じ理由）ため、これが
                // 「ドラッグ直前の値」になる。`tasks` prop 由来の `tasksRef` を使うと、
                // 直前に子をドラッグして確定した直後（`revalidatePath` が返る前）に
                // サマリーを掴んだ場合、その子だけ確定前の日付へ巻き戻ってしまい、
                // まさに防ごうとしている画面と DB の食い違いを作る（Cursor Bugbot 指摘）。
                // SVAR の内部状態はドラッグ確定時に更新され、サーバ確定に失敗したときは
                // `applyDragChange` が巻き戻すので、常に DB と一致している。
                const target = api.getTask(ev.id);
                if (target?.type === "summary") {
                  // 親子構造だけは prop 由来で引く（日付と違い、ドラッグでは変わらない）。
                  const rows = tasksRef.current;
                  for (const id of [String(ev.id), ...descendantIdsOf(rows, String(ev.id))]) {
                    const authoritative = api.getTask(id);
                    if (!authoritative?.start || !authoritative?.end) {
                      continue;
                    }
                    const start = authoritative.start;
                    const end = authoritative.end;
                    // 同じ値を書いても SVAR は「変化なし」とみなして座標を再計算しない
                    // （実測でバーがずれたまま残った）。いったん別の値を書いてから
                    // 正しい値に戻し、再計算を強制する。
                    const nudged = new Date(start.getTime() + 24 * 60 * 60 * 1000);
                    api.exec("update-task", { id, task: { start: nudged, end }, skipUndo: true });
                    api.exec("update-task", { id, task: { start, end }, skipUndo: true });
                  }
                  notifications.show({
                    color: "gray",
                    message: "サマリーの期間は子タスクから自動で決まります",
                  });
                  return false;
                }

                // どちらの端を動かしたかは `task.start`/`task.end` の有無で判定する。
                // マイルストーンは SVAR が終了日を持たず、移動でも `end` が無い。
                // `task.start`/`task.end` の値自体は SVAR が返す時点ではまだ変更前の
                // スナップショットのため使わず、`diff`（実測で確認済みの整数の日数）だけを
                // Δ として使う。
                const action =
                  target?.type === "milestone"
                    ? moveTaskAction
                    : ev.task.end === undefined
                      ? resizeTaskStartAction
                      : ev.task.start === undefined
                        ? resizeTaskEndAction
                        : moveTaskAction;
                // intercept の時点では今回の移動がまだ適用されていないため、
                // 確定待ちが無ければ `api.getTask` の値が保存済みの期間になる。
                const taskId = String(ev.id);
                const pending = pendingMovesRef.current.get(taskId);
                if (pending) {
                  pendingMovesRef.current.set(taskId, { ...pending, count: pending.count + 1 });
                } else if (target?.start) {
                  pendingMovesRef.current.set(taskId, {
                    count: 1,
                    saved: { start: target.start, end: target.end ?? target.start },
                  });
                }
                // Shiftキーの押下状態は intercept 時点（ドラッグ確定の瞬間）でスナップ
                // ショットを取る。キュー内で待機して実行が遅れる `applyDragChange` の
                // 内部で都度 `shiftPressedRef.current` を読むと、キュー待機中にユーザーが
                // Shiftを離した場合、決定D-08（Shiftドラッグは連動を切る）に反して
                // 連動ONのまま確定してしまう（Cursor Bugbot指摘）。
                const bypassSync = shiftPressedRef.current;
                // 前のドラッグ/Undoのサーバ確定を待ってから次を実行する（直列化、
                // `enqueue` 定義部のコメント参照）。`applyDragChange` 自体は内部で全
                // エラーを `notifications` に変換して握りつぶす設計だが、万一の例外で
                // チェーンが途切れないよう `enqueue` 側で保険の catch をしている。
                enqueue(() => applyDragChange(taskId, diff, action, bypassSync));

                return true; // 楽観的にローカル反映を許可し、結果はサーバ確定後に上書きする。
              });

              api.intercept("add-link", (ev) => {
                const { source, target } = ev.link;
                if (source === undefined || target === undefined) {
                  return true;
                }
                // 循環検出等のサーバ側バリデーションを待つ必要があるため、
                // 一旦キャンセルしてからサーバの検証結果を見て正式に反映する
                // （update-task と異なり悲観的に扱う）。
                void applyAddLink(String(source), String(target));
                return false;
              });

              api.intercept("delete-link", (ev) => {
                void applyDeleteLink(String(ev.id));
                return false;
              });
            }}
          />
        </Willow>
      </div>
    </div>
  );
});
