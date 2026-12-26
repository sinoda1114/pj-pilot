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

/** 漏れた画面では、ログイン画面ではなくエラー画面が出る（`proxy.test.ts` が全画面と突き合わせる）。 */
export const config = {
  matcher: ["/projects/:path*", "/dashboard/:path*"],
};
