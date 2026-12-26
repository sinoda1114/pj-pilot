import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "./db/schema";

const BASE_URL = "http://localhost:3000";
const dir = mkdtempSync(join(tmpdir(), "pj-pilot-auth-test-"));

vi.stubEnv("TURSO_DATABASE_URL", `file:${join(dir, "test.db")}`);
vi.stubEnv("BETTER_AUTH_URL", BASE_URL);
vi.stubEnv("BETTER_AUTH_SECRET", "test-only-secret-1234567890-abcdefghijklmnop");
vi.stubEnv("GOOGLE_CLIENT_ID", "test-client-id");
vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-client-secret");
vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "example.com");

const { auth } = await import("./auth");
const { db } = await import("./db");

interface GoogleProfile {
  sub: string;
  email: string;
  email_verified: boolean;
}

function idTokenFor(profile: GoogleProfile): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "https://accounts.google.com",
    aud: "test-client-id",
    iat: now,
    exp: now + 600,
    name: "テスト",
    ...profile,
  };
  return `${encode({ alg: "RS256" })}.${encode(claims)}.signature`;
}

/** Google から戻ってきたところまでを実際のハンドラーで動かす。Google のトークン応答だけを差し替える。 */
async function signInWithGoogle(profile: GoogleProfile) {
  const start = await auth.handler(
    new Request(`${BASE_URL}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE_URL },
      body: JSON.stringify({
        provider: "google",
        callbackURL: "/projects",
        errorCallbackURL: "/sign-in",
      }),
    }),
  );
  const { url } = (await start.json()) as { url: string };
  const state = new URL(url).searchParams.get("state") ?? "";

  vi.stubGlobal("fetch", async () =>
    Response.json({ access_token: "access", token_type: "Bearer", id_token: idTokenFor(profile) }),
  );
  const callback = await auth.handler(
    new Request(
      `${BASE_URL}/api/auth/callback/google?${new URLSearchParams({ state, code: "code" })}`,
      { headers: { cookie: toCookieHeader(start) } },
    ),
  );
  const location = new URL(callback.headers.get("location") ?? "about:blank", BASE_URL);
  return {
    path: location.pathname,
    error: location.searchParams.get("error"),
    loggedIn: toCookieHeader(callback).includes("session_token="),
  };
}

function toCookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

async function userExists(email: string): Promise<boolean> {
  return (await db.select().from(schema.user).where(eq(schema.user.email, email))).length > 0;
}

describe("Google ログイン", () => {
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./drizzle" });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "example.com");
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    globalThis.__pjPilotDbHandle?.client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("許可ドメインの確認済みメールならログインできる", async () => {
    const result = await signInWithGoogle({
      sub: "1",
      email: "alice@example.com",
      email_verified: true,
    });

    expect(result).toEqual({ path: "/projects", error: null, loggedIn: true });
  });

  it("未確認のメールは、許可ドメインでもアカウントを作らずに拒否する", async () => {
    const result = await signInWithGoogle({
      sub: "2",
      email: "unverified@example.com",
      email_verified: false,
    });

    expect(result).toEqual({ path: "/sign-in", error: "email_not_verified", loggedIn: false });
    expect(await userExists("unverified@example.com")).toBe(false);
  });

  it("許可外ドメインは、アカウントを作らずにログイン画面へ戻す", async () => {
    const result = await signInWithGoogle({
      sub: "3",
      email: "eve@evil.test",
      email_verified: true,
    });

    expect(result).toEqual({ path: "/sign-in", error: "email_not_allowed", loggedIn: false });
    expect(await userExists("eve@evil.test")).toBe(false);
  });

  it("登録済みでも、許可ドメインから外れたら次のログインを拒否する", async () => {
    const profile = { sub: "4", email: "bob@example.com", email_verified: true };
    expect((await signInWithGoogle(profile)).loggedIn).toBe(true);

    vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "other.example");

    expect(await signInWithGoogle(profile)).toEqual({
      path: "/sign-in",
      error: "email_not_allowed",
      loggedIn: false,
    });
  });

  it("ログイン開始の記録が見つからないまま戻ってきたら、ログイン画面へ戻す", async () => {
    const response = await auth.handler(
      new Request(`${BASE_URL}/api/auth/callback/google?state=unknown&code=code`),
    );

    expect(new URL(response.headers.get("location") ?? "", BASE_URL).pathname).toBe("/sign-in");
  });
});
