import { describe, expect, it } from "vitest";
import { formatDateTimeJst } from "./date-time";

describe("formatDateTimeJst", () => {
  it("UTC では前日の時刻も、日本時間の日付と時刻で表示する", () => {
    expect(formatDateTimeJst(new Date("2026-12-25T15:30:00Z"))).toBe("2026/12/26 0:30");
  });

  it("日時が無ければ - を表示する", () => {
    expect(formatDateTimeJst(null)).toBe("-");
  });
});
