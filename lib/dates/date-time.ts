const JST_DATE_TIME_FORMAT = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Tokyo",
});

/** 日時を日本時間で表示する。サーバーのタイムゾーン（Vercel は UTC）に左右されない。 */
export function formatDateTimeJst(value: Date | null): string {
  return value ? JST_DATE_TIME_FORMAT.format(value) : "-";
}
