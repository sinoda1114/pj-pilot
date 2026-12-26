/**
 * ゴミ箱の物理削除エンドポイント。Vercel Cron（`vercel.json`）が日次で呼ぶ。
 *
 * `CRON_SECRET` が未設定なら 500 で拒否する。検証を省いて通すと、設定漏れだけで
 * 誰でも物理削除を起こせてしまう。
 */

import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import type { LibSQLDatabase } from "drizzle-orm/libsql";
import { db } from "../../../../lib/db";
import type * as schema from "../../../../lib/db/schema";
import { purgeExpiredTrash } from "../../../../lib/tasks/purge";

type AuthResult = { ok: true } | { ok: false; status: 401 | 500; message: string };

/**
 * 単純な `!==` 比較だとレスポンス時間の差からシークレットを推測される
 * タイミング攻撃（CWE-208）の余地があるため、定数時間比較を使う
 * （`/security-review` 指摘）。長さが異なる場合は `timingSafeEqual` が
 * 例外を投げるため、その分岐だけは先に弾く。
 */
function isAuthorizedHeader(authHeader: string | null, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(authHeader ?? "");
  if (actual.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(actual, expected);
}

function checkAuthorization(request: Request): AuthResult {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return { ok: false, status: 500, message: "CRON_SECRET が設定されていません" };
  }

  const authHeader = request.headers.get("authorization");
  if (!isAuthorizedHeader(authHeader, secret)) {
    return { ok: false, status: 401, message: "Unauthorized" };
  }

  return { ok: true };
}

/** `lib/db` の接続先は環境変数で決まるため、テストから DB を渡せるように引数で受け取る。 */
export async function handlePurgeTrashRequest(
  request: Request,
  database: LibSQLDatabase<typeof schema>,
): Promise<Response> {
  const auth = checkAuthorization(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  const result = await purgeExpiredTrash(database);
  return NextResponse.json(result, { status: 200 });
}

// Vercel Cron は GET でリクエストする。手動トリガー用に POST も同じ挙動で受ける。
export async function GET(request: Request): Promise<Response> {
  return handlePurgeTrashRequest(request, db);
}

export async function POST(request: Request): Promise<Response> {
  return handlePurgeTrashRequest(request, db);
}
