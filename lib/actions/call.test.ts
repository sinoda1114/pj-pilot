import { redirect } from "next/navigation";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callAction, CONNECTION_FAILURE_MESSAGE } from "./call";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("callAction", () => {
  it("Server Action の結果をそのまま返す", async () => {
    const result = { ok: true as const, id: "task-1" };
    expect(await callAction(async () => result)).toBe(result);
  });

  it("通信に失敗したら、失敗の結果として返す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await callAction(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(result).toEqual({ ok: false, message: CONNECTION_FAILURE_MESSAGE });
  });

  it("redirect は通信の失敗として扱わない", async () => {
    await expect(callAction(async () => redirect("/sign-in"))).rejects.toThrow("NEXT_REDIRECT");
  });
});
