// 通信なしで開けるようにするための、ビルドの部品（変更提案 add-offline、判断 fa92）。
// ビルドの最後に dist/ を読み、取っておくファイルの一覧（場所と中身のハッシュ）を埋め込んだ sw.js を作る。
// 一覧をビルドの結果から作るので、ファイルや画面の文を足しても、書き足すものは無い。
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix, resolve } from "node:path";
import { build, type Plugin } from "vite";
import type { OfflineBuild } from "../src/ui/web/offline/worker-steps.ts";

const ROOT = join(import.meta.dirname, "..");
const FONT_PACKAGES = ["@fontsource/mochiy-pop-one", "@fontsource/zen-maru-gothic"];

/** 字の形のファイル（1 つの字体を、字の範囲ごとに分けたもの） */
export interface FontFile {
  readonly family: string;
  /** dist/ からの場所 */
  readonly path: string;
  readonly ranges: readonly (readonly [first: number, last: number])[];
}

/** 見た目のファイル（CSS）から、字の形のファイルの一覧を取り出す */
export function fontFiles(css: string, cssPath: string): FontFile[] {
  return [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body = ""]) => {
    const value = (pattern: RegExp): string => {
      const found = pattern.exec(body)?.[1];
      if (found === undefined)
        throw new Error(`${cssPath}: @font-face を読めません: ${body.slice(0, 200)}`);
      return found.trim();
    };
    return {
      family: value(/font-family:([^;}]+)/).replace(/["']/g, ""),
      path: posix.join(posix.dirname(cssPath), value(/url\(["']?([^)"']+)["']?\)/)),
      ranges: value(/unicode-range:([^;}]+)/)
        .split(",")
        .map(unicodeRange),
    };
  });
}

/** CSS の字の範囲。"U+3042"、"U+3041-3096"、"U+30??"（? は 0〜F のどれか） */
function unicodeRange(text: string): readonly [number, number] {
  const [first = "", last = first] = text.trim().replace(/^U\+/i, "").split("-");
  const range = [
    Number.parseInt(first.replaceAll("?", "0"), 16),
    Number.parseInt(last.replaceAll("?", "F"), 16),
  ] as const;
  if (range.some(Number.isNaN)) throw new Error(`字の範囲を読めません: ${text}`);
  return range;
}

/** ページとプログラムに入っている字。画面に出る文は、必ずこの中にある */
export function charactersIn(texts: readonly string[]): Set<number> {
  return new Set(texts.flatMap((text) => [...text].map((c) => c.codePointAt(0) ?? 0)));
}

/** 字の一覧に要る、字の形のファイル */
export function fontFilesFor(fonts: readonly FontFile[], characters: ReadonlySet<number>) {
  return fonts.filter(({ ranges }) =>
    [...characters].some((c) => ranges.some(([first, last]) => first <= c && c <= last)),
  );
}

/** dist/ から、取っておくファイルの一覧を作る。画面の字に要らない字の形と、使用条件の文は除く */
export function offlineFiles(dist: string): OfflineBuild["files"] {
  const paths = readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => posix.join(entry.parentPath.slice(dist.length + 1), entry.name))
    .filter((path) => path !== ".nojekyll" && path !== "sw.js" && !path.startsWith("licenses/"))
    .sort();
  const text = (path: string) => readFileSync(join(dist, path), "utf8");
  const fonts = paths.filter((p) => p.endsWith(".css")).flatMap((p) => fontFiles(text(p), p));
  const needed = new Set(
    fontFilesFor(fonts, charactersIn(paths.filter((p) => /\.(html|js)$/.test(p)).map(text))).map(
      (font) => font.path,
    ),
  );
  return paths
    .filter((path) => !path.endsWith(".woff2") || needed.has(path))
    .map((path) => ({
      // ページは、開くときのアドレス（フォルダの場所）で取っておく
      path: path === "index.html" ? "./" : path,
      integrity: `sha256-${createHash("sha256")
        .update(readFileSync(join(dist, path)))
        .digest("base64")}`,
    }));
}

/** trialDir は、本物の場所の下にある、確かめ用のページの場所 */
export function offlineBuild(dist: string, trial: boolean, trialDir: string): OfflineBuild {
  const files = offlineFiles(dist);
  return {
    prefix: trial ? "nekopatch-preview-" : "nekopatch-main-",
    version: createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 12),
    files,
    leaveAlone: [`${trialDir}/`],
  };
}

/** 字体の部品の CSS から、古い形式（woff）を除く。今のブラウザはどれも woff2 を読むので、配るファイルを半分にする */
export function woff2Only(css: string): string {
  return css.replace(/,\s*url\([^)]*\.woff\)\s*format\(["']woff["']\)/g, "");
}

export function offline(trial: boolean, trialDir: string): Plugin[] {
  let dist = "";
  return [
    {
      name: "nekopatch-woff2-only",
      apply: "build",
      enforce: "pre",
      transform(code, id) {
        return /@fontsource\/.*\.css$/.test(id) ? woff2Only(code) : null;
      },
    },
    {
      name: "nekopatch-offline",
      apply: "build",
      configResolved(config) {
        dist = resolve(config.root, config.build.outDir);
      },
      async closeBundle() {
        const require = createRequire(import.meta.url);
        mkdirSync(join(dist, "licenses"), { recursive: true });
        for (const name of FONT_PACKAGES)
          writeFileSync(
            join(dist, "licenses", `${name.replace("@fontsource/", "")}.txt`),
            readFileSync(join(dirname(require.resolve(`${name}/package.json`)), "LICENSE")),
          );
        await build({
          configFile: false,
          root: ROOT,
          publicDir: false,
          logLevel: "warn",
          define: { __OFFLINE_BUILD__: JSON.stringify(offlineBuild(dist, trial, trialDir)) },
          build: {
            outDir: dist,
            emptyOutDir: false,
            rolldownOptions: {
              input: join(ROOT, "src/ui/web/offline/sw.ts"),
              output: { format: "iife", entryFileNames: "sw.js" },
            },
          },
        });
      },
    },
  ];
}
