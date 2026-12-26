import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

const eslintConfig = [
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "MemberExpression[object.name=/^(db|tx|database)$/][property.name=/^(select|selectDistinct|query)$/]",
          message:
            "削除済みの絞り込み漏れを防ぐため、lib/db/queries.ts の関数か lib 配下の service を使ってください。",
        },
      ],
    },
  },
  {
    ignores: [
      "**/.next/**",
      "**/node_modules/**",
      "coverage/**",
      "playwright-report/**",
      ".claude/worktrees/**",
      // ベンダリングした外部スキル（claude-kit 経由）。本体のコードではないため対象外にする。
      ".claude/skills/**",
    ],
  },
];

export default eslintConfig;
