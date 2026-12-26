/**
 * 未ログインのアクセスを `/sign-in` へ振り向ける軽量チェック。Cookie の有無だけを見る。
 *
 * 正式な検証（ドメイン制限を含む）は各ページの `requireLogin(await getSession())` が担い、
 * そこで弾かれたものは `app/error.tsx` が受け止める。
 */
import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";

export function proxy(request: NextRequest) {
  const sessionCookie = getSessionCookie(request);

  if (!sessionCookie) {
    const signInUrl = new URL("/sign-in", request.url);
    return NextResponse.redirect(signInUrl);
  }

  return NextResponse.next();
}

/**
 * 保護対象のパス。**ログインが要る画面を追加したら必ずここにも足すこと。**
 * 漏らしてもデータは出ない（ページ側の `requireLogin` が例外を投げる）が、
 * 利用者にはログイン導線ではなく汎用エラー画面が出る。実際に Phase 2 で
 * 追加した `/dashboard` がここから漏れていた。`e2e/auth-redirect.spec.ts` が
 * 一覧を突き合わせているので、足し忘れると E2E が落ちる。
 */
export const config = {
  matcher: ["/projects/:path*", "/dashboard/:path*"],
};
