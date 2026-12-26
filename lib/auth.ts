/**
 * Better Auth サーバー側インスタンス（決定 D-04）。Google OAuth のみを有効にし、
 * 決定 D-07（許可ドメイン制限）を `user.validateUserInfo` で強制する。
 *
 * `validateUserInfo` は初回と2回目以降のどちらのログインでも呼ばれる。発行済みの
 * セッションには効かないため、`lib/auth/session.ts` でも同じ判定をする（多層防御）。
 *
 * `plugins: [nextCookies()]` は公式のNext.js統合ドキュメントが推奨する設定
 * （Server Action からの呼び出しでも Cookie が正しく設定されるようにする）。
 * プラグイン配列の最後に置く必要がある。
 *
 * `account.encryptOAuthTokens: true` — Better Authは既定でaccessToken/
 * refreshToken/idTokenを平文でDBに保存する。本アプリはログイン後にGoogle
 * APIを呼ばず、この値を実際には使わないため、DB漏洩時の被害を減らす目的で
 * 暗号化を有効にする（Amazon Q指摘、CWE-312）。
 */
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { db } from "./db";
import * as schema from "./db/schema";
import { findEmailRejection } from "./auth/domain-restriction";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} environment variable is required`);
  }
  return value;
}

export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: "sqlite", schema }),
  // 未設定だと better-auth は baseURL と trustedOrigins を**リクエストの Host から
  // 導出**する（実測でその旨の警告と、Host 由来の callback URL 生成を確認）。
  // Vercel は登録済みドメイン以外を当該デプロイへルーティングしないため実害は
  // 想定しにくいが、設定漏れは Preview で redirect_uri が Google 未登録の URL に
  // なってログインが壊れる形でも出る。GOOGLE_* と同じく起動時に fail-fast させる。
  baseURL: requireEnv("BETTER_AUTH_URL"),
  socialProviders: {
    google: {
      clientId: requireEnv("GOOGLE_CLIENT_ID"),
      clientSecret: requireEnv("GOOGLE_CLIENT_SECRET"),
    },
  },
  account: {
    encryptOAuthTokens: true,
  },
  user: {
    validateUserInfo: ({ user }) => {
      const rejection = findEmailRejection(user, process.env.ALLOWED_EMAIL_DOMAINS);
      if (rejection) {
        return { error: rejection };
      }
    },
  },
  // ログイン開始の記録が期限切れだと、`errorCallbackURL` も失われてここへ飛ぶ。
  onAPIError: { errorURL: "/sign-in" },
  plugins: [nextCookies()],
});
