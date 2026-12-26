import { unstable_rethrow } from "next/navigation";

export interface ConnectionFailure {
  ok: false;
  message: string;
}

export const CONNECTION_FAILURE_MESSAGE =
  "サーバーと通信できませんでした。再読み込みして、保存されているか確認してください。";

/**
 * 通信の失敗（例外）を、Server Action が返す失敗と同じ形にそろえる。
 * 応答だけが失われた場合は保存済みのことがあるため、「保存されていない」とは断定しない。
 */
export async function callAction<T>(action: () => Promise<T>): Promise<T | ConnectionFailure> {
  try {
    return await action();
  } catch (error) {
    // ログイン画面への redirect などは Next.js に処理させる。
    unstable_rethrow(error);
    console.error(error);
    return { ok: false, message: CONNECTION_FAILURE_MESSAGE };
  }
}
