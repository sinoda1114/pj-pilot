import { readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { expect, it } from "vitest";
import { config } from "./proxy";

/** 未ログインでも開ける画面。`/` は `/projects` へ転送するだけ。 */
const PUBLIC_PATHS = ["/", "/sign-in"];

const pagePaths = readdirSync(join(import.meta.dirname, "app"), {
  recursive: true,
  encoding: "utf8",
})
  .filter((file) => basename(file) === "page.tsx")
  .map((file) => join("/", dirname(file)).replaceAll(/\[\w+\]/g, "some-id"));

it("ログインが要る画面だけが、未ログイン時にログイン画面へ飛ばす対象になっている", () => {
  const protectedPaths = pagePaths.filter((url) =>
    unstable_doesMiddlewareMatch({ config, nextConfig: {}, url }),
  );

  expect(pagePaths).toEqual(expect.arrayContaining(PUBLIC_PATHS));
  expect(new Set(protectedPaths)).toEqual(
    new Set(pagePaths.filter((url) => !PUBLIC_PATHS.includes(url))),
  );
});
