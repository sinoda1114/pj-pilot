/**
 * DB 接続層。本番は Turso への HTTP 接続、ローカル開発とテストはファイル DB を使う。
 *
 * 外部キー制約は当てにしない（決定 D-06/R-7）。Turso の HTTP 接続では
 * `PRAGMA foreign_keys = ON` を接続ごとに保証できない。
 *
 * 一方 `@libsql/client` のローカルドライバは既定で `foreign_keys = 1` になる。そのため
 * 同じバグが、ローカルでは例外、本番では無言の孤児として現れる。本番相当を検証するテストでは
 * `PRAGMA foreign_keys = OFF` を明示すること（`lib/tasks/purge.test.ts` の孤児検証がその例）。
 */

import { createClient, type Client } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import * as schema from "./schema";

export interface DbHandle {
  client: Client;
  db: LibSQLDatabase<typeof schema>;
}

/**
 * ローカルのファイル DB に対する busy timeout（ミリ秒）。
 *
 * SQLite の既定は 0 で、他の接続がロックを持っていると即座に `SQLITE_BUSY` で失敗する。
 * E2E では Playwright と Next.js サーバーの2つのプロセスが同じ `file:local.db` に書き込むため、
 * CI が不安定になる（`workers: 1` はプロセス間の競合には効かない）。
 *
 * 長すぎるとデッドロックの発見が遅れるので、Playwright の各アクションのタイムアウトより短くする。
 *
 * ⚠️ 同一プロセス内の競合には効かない（`createDb` の `busyTimeoutMs` 参照）。
 */
export const LOCAL_BUSY_TIMEOUT_MS = 5000;

export interface CreateDbOptions {
  /**
   * ローカルのファイル DB に対する busy timeout（ミリ秒）。既定は
   * {@link LOCAL_BUSY_TIMEOUT_MS}。**0 を渡すと即エラー**（SQLite の既定挙動）になる。
   *
   * 0 を明示的に渡すべきなのは「同一プロセス内で2つの書き込みを競合させる」テスト
   * （TOCTOU 対策の検証）だけ。`@libsql/client` のローカルドライバは同期実行のため、
   * 待機中はイベントループごと止まる。同一プロセスではロックを持っている側の
   * continuation が走れず、待っても永久に解放されない。待つだけ無駄で、
   * タイムアウト分だけ固まってから結局失敗する。
   *
   * 逆に**プロセス間**（Playwright のテストプロセス ↔ Next.js サーバープロセス）では、
   * 相手は別のイベントループで動いているので、待てば解放される。これが本来の狙い。
   */
  busyTimeoutMs?: number;
}

/**
 * DB ハンドルを作成する。`url` を省略するとローカルのファイル DB
 * （`file:local.db`、テストでは呼び出し側が個別のパスを渡す）を使う。
 *
 * ただし Vercel 上（`VERCEL` 環境変数が設定される）で `url` も
 * `TURSO_DATABASE_URL` も無い場合はエラーにする。黙ってローカルの
 * ファイル DB にフォールバックすると、サーバレス環境では毎回まっさらな
 * ファイルに書き込むことになり、「データが保存されない」という
 * 原因不明の障害になる（Devin レビュー指摘）。
 */
export function createDb(
  url?: string,
  authToken?: string,
  options: CreateDbOptions = {},
): DbHandle {
  const resolvedUrl = url ?? process.env.TURSO_DATABASE_URL;

  if (!resolvedUrl) {
    if (process.env.VERCEL) {
      throw new Error(
        "TURSO_DATABASE_URL が設定されていません。Vercel の環境変数を確認してください。",
      );
    }
  }

  const client = createClient({
    url: resolvedUrl ?? "file:local.db",
    authToken: authToken ?? process.env.TURSO_AUTH_TOKEN,
    // `PRAGMA busy_timeout` を後から execute するのではなく、この設定オプションを使う。
    // `@libsql/client` の型定義に「client が開くすべての接続に適用される。
    // `transaction()` の後に内部的に作られる接続も含む」と明記されており、
    // 手動 PRAGMA では `db.transaction()`（lib/tasks/hierarchy.ts 等が TOCTOU 対策で
    // 多用している）の内部接続に効かず、肝心のところで取りこぼすため。
    // 実測でも、設定オプションなら通常の execute と transaction() の両方で
    // ロック解放を待って成功することを確認済み。
    // remote（Turso の HTTP 接続）ではこのオプションは無視される、と型定義に明記がある。
    timeout: options.busyTimeoutMs ?? LOCAL_BUSY_TIMEOUT_MS,
  });

  const db = drizzle(client, { schema });

  return { client, db };
}

/**
 * ローカルドライバでは既定で有効なので、有効であることを明示するだけの関数。
 * 本番の Turso HTTP 接続では効果が保証されないため呼び出さない。
 */
export async function enableForeignKeysForLocalDev(client: Client): Promise<void> {
  await client.execute("PRAGMA foreign_keys = ON;");
}
