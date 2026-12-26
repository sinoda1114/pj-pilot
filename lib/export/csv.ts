/**
 * CSV 生成の純粋関数。DB・React・DOM に依存させず、ダウンロードは呼び出し側に置く。
 * 書式は RFC 4180 に従う。
 */

/**
 * UTF-8 BOM（U+FEFF）。
 *
 * Excel は BOM の無い UTF-8 CSV を環境の既定コードページ（日本語 Windows なら CP932）
 * として読むため、日本語が文字化けする。一方で機械処理（スクリプトや別システムへの取り込み）
 * では BOM が余計な先頭バイトになり、1 列目のヘッダー名の比較を壊すことがある。
 * そのため BOM は `toCsv` では付けず、Excel 向けの `toExcelCsv` だけで付ける。
 *
 * 値をリテラルの不可視文字ではなくエスケープ表記で書いているのは、
 * エディタや整形ツールに落とされても壊れないようにするため。
 */
export const UTF8_BOM = "\uFEFF";

const FIELD_SEPARATOR = ",";
const ROW_SEPARATOR = "\r\n";

const NEEDS_QUOTING_PATTERN = /[",\r\n]/;

export interface CsvColumn<TRow> {
  header: string;
  value: (row: TRow) => string | number | null | undefined;
}

/** 1 フィールドを RFC 4180 の規則でエスケープする。値の中身そのものは書き換えない。 */
function escapeField(value: string): string {
  if (!NEEDS_QUOTING_PATTERN.test(value)) {
    return value;
  }
  return `"${value.replaceAll('"', '""')}"`;
}

function stringifyValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return "";
  }
  return typeof value === "number" ? String(value) : value;
}

/**
 * 行の配列を CSV 文字列に変換する。
 *
 * 行が 0 件でもヘッダー行だけは返す。完全な空文字を返すと「取得に失敗した」のか
 * 「該当 0 件だった」のかを受け取った側が区別できないため。
 */
export function toCsv<TRow>(rows: readonly TRow[], columns: readonly CsvColumn<TRow>[]): string {
  const headerLine = columns.map((column) => escapeField(column.header)).join(FIELD_SEPARATOR);
  const bodyLines = rows.map((row) =>
    columns.map((column) => escapeField(stringifyValue(column.value(row)))).join(FIELD_SEPARATOR),
  );

  return [headerLine, ...bodyLines].join(ROW_SEPARATOR);
}

/**
 * 表計算ソフトが数式の始まりとみなす先頭文字。日本語版 Excel は全角の記号も数式として扱う。
 * https://owasp.org/www-community/attacks/CSV_Injection
 */
const FORMULA_PREFIX_PATTERN = /^[=+\-@\t\r\n＝＋－＠]/;

/**
 * Excel で開くための CSV。BOM を付け、数式として実行されうる文字列は先頭に `'` を足して
 * 文字列のまま表示させる（CSV インジェクション対策）。数値は対象にしない。
 */
export function toExcelCsv<TRow>(
  rows: readonly TRow[],
  columns: readonly CsvColumn<TRow>[],
): string {
  const safeColumns = columns.map((column) => ({
    ...column,
    value: (row: TRow) => {
      const value = column.value(row);
      return typeof value === "string" && FORMULA_PREFIX_PATTERN.test(value) ? `'${value}` : value;
    },
  }));
  return `${UTF8_BOM}${toCsv(rows, safeColumns)}`;
}

export function buildCsvFileName(prefix: string, dateOnly: string): string {
  return `${prefix}-${dateOnly}.csv`;
}
