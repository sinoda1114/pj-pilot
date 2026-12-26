import type { EmailRejection } from "./domain-restriction";

export interface SignInErrorMessage {
  title: string;
  message: string;
}

const FAILED_TITLE = "ログインできませんでした";

const EMAIL_REJECTION_MESSAGES: Record<EmailRejection, SignInErrorMessage> = {
  email_not_allowed: {
    title: FAILED_TITLE,
    message: "このメールアドレスは許可されていません。社内アカウントで再度お試しください。",
  },
  email_not_verified: {
    title: FAILED_TITLE,
    message:
      "Google アカウントのメールアドレスが確認されていません。Google で確認を済ませてから再度お試しください。",
  },
};

/** `/sign-in?error=` の値ごとの案内。`access_denied` は Google、残りは Better Auth が付ける。 */
const MESSAGES = new Map<string, SignInErrorMessage>([
  ...Object.entries(EMAIL_REJECTION_MESSAGES),
  [
    "access_denied",
    {
      title: "ログインを取り消しました",
      message: "続ける場合は、もう一度ログインしてください。",
    },
  ],
  [
    "state_mismatch",
    {
      title: FAILED_TITLE,
      message: "ログインの有効時間が過ぎた可能性があります。もう一度ログインしてください。",
    },
  ],
]);

export function signInErrorMessage(code: string): SignInErrorMessage {
  return (
    MESSAGES.get(code) ?? {
      title: FAILED_TITLE,
      message: "しばらくしてから再度お試しください。",
    }
  );
}
