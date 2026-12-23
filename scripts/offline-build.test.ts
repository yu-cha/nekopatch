import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fontFiles, offlineBuild } from "./offline-build.ts";

let dist = "";
const read = (path: string) => readFileSync(join(dist, path), "utf8");
const all = () =>
  readdirSync(dist, { recursive: true, encoding: "utf8" }).filter((p) => /\.\w+$/.test(p));

// 配信するファイルを、本当に作って調べる
beforeAll(async () => {
  dist = mkdtempSync(join(tmpdir(), "nekopatch-dist-"));
  await build({ logLevel: "error", build: { outDir: dist, emptyOutDir: true } });
}, 180_000);
afterAll(() => rmSync(dist, { recursive: true, force: true }));

/** 部品に付いている、字の範囲の表（ビルドの処理とは別の出所） */
function fontTable(name: string): [part: string, ranges: [number, number][]][] {
  const require = createRequire(import.meta.url);
  const table: Record<string, string> = JSON.parse(
    readFileSync(require.resolve(`@fontsource/${name}/unicode.json`), "utf8"),
  );
  return Object.entries(table).map(([part, text]) => [
    part.replace(/[[\]]/g, ""),
    text.split(",").map((range) => {
      const [first = "", last = first] = range.replace("U+", "").split("-");
      return [Number.parseInt(first, 16), Number.parseInt(last, 16)];
    }),
  ]);
}

describe("取っておく一覧", () => {
  it("画面の文の字の形はすべて取っておく", () => {
    const kept = offlineBuild(dist, false).files.map((file) => file.path);
    const scripts = all().filter((p) => p.startsWith("assets/") && p.endsWith(".js"));
    const characters = new Set([read("index.html"), ...scripts.map(read)].join(""));
    // ページの文と、プログラムの中の文の両方を見ていること
    for (const c of "ねこパッチ難盤面もらった") expect(characters).toContain(c);

    const missing: string[] = [];
    for (const [name, weights] of [
      ["mochiy-pop-one", ["400"]],
      ["zen-maru-gothic", ["500", "700"]],
    ] as const) {
      const table = fontTable(name);
      for (const c of characters) {
        const code = c.codePointAt(0) ?? 0;
        for (const [part, ranges] of table) {
          if (!ranges.some(([first, last]) => first <= code && code <= last)) continue;
          for (const weight of weights)
            if (!kept.some((p) => p.startsWith(`assets/${name}-${part}-${weight}-normal-`)))
              missing.push(`${c} ${name} ${part} ${weight}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("一覧のファイルはどれも配信するファイルにあり、中身のハッシュが合う。sw.js に埋め込まれている", () => {
    const { files } = offlineBuild(dist, false);
    const sw = read("sw.js");
    for (const { path, integrity } of files) {
      const body = readFileSync(join(dist, path === "./" ? "index.html" : path));
      expect(integrity).toBe(`sha256-${createHash("sha256").update(body).digest("base64")}`);
      expect(sw).toContain(integrity);
    }
    const paths = files.map((file) => file.path);
    // 字の形、仕組みそのもの、使用条件の文、配信元への印（.nojekyll）のほかは、アイコンも含めて全部入る
    const others = all().filter(
      (p) =>
        !p.endsWith(".woff2") && !["sw.js", ".nojekyll"].includes(p) && !p.startsWith("licenses/"),
    );
    expect(others).toContain("icon-192.png");
    expect(paths.filter((p) => !p.endsWith(".woff2")).sort()).toEqual(
      others.map((p) => (p === "index.html" ? "./" : p)).sort(),
    );
  });

  it("中身が 1 つでも変われば、版の名前が変わる", () => {
    const small = mkdtempSync(join(tmpdir(), "nekopatch-small-"));
    try {
      const versionWith = (icon: string) => {
        writeFileSync(join(small, "index.html"), "ページ");
        writeFileSync(join(small, "icon-192.png"), icon);
        return offlineBuild(small, false).version;
      };
      const before = versionWith("絵");
      expect(versionWith("別の絵")).not.toBe(before);
      expect(versionWith("絵")).toBe(before);
    } finally {
      rmSync(small, { recursive: true, force: true });
    }
  });

  it("画面に要らない字の形は、先に取っておかない（取っておくのは 2MB まで）", () => {
    const { files } = offlineBuild(dist, false);
    const size = files.reduce(
      (sum, { path }) =>
        sum + readFileSync(join(dist, path === "./" ? "index.html" : path)).byteLength,
      0,
    );
    expect(size).toBeLessThan(2_000_000);
  });

  it("本物と確かめ用で取り置きの名前を分け、確かめ用の場所には手を出さない", () => {
    const main = offlineBuild(dist, false);
    const trial = offlineBuild(dist, true);
    expect(main.prefix.startsWith(trial.prefix) || trial.prefix.startsWith(main.prefix)).toBe(
      false,
    );
    expect(main.leaveAlone).toEqual(["preview/"]);
    expect(read("sw.js")).toContain(main.prefix);
  });
});

describe("配信するファイル", () => {
  it("よそのサイトから何も読み込まない", () => {
    const html = read("index.html");
    const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/)?.[1] ?? "";
    const sources = csp.split(";").flatMap((part) => part.trim().split(/\s+/).slice(1));
    expect(sources.length).toBeGreaterThan(0);
    expect(new Set(sources)).toEqual(new Set(["'none'", "'self'"]));
    expect(html).not.toMatch(/(?:src|href)="(?:https?:)?\/\//);
    for (const path of all().filter((p) => p.endsWith(".css"))) {
      const loads = [...read(path).matchAll(/url\(["']?([^)"']+)|@import\s+["']([^"']+)/g)];
      expect(loads.length).toBeGreaterThan(0);
      // data: の埋め込みも、ページの決まり（CSP）で止まるので使わない
      for (const [, url, imported] of loads)
        expect(url ?? imported).not.toMatch(/^(?:[a-z]+:|\/\/)/i);
    }
  });

  it("取り置きの仕組みに、ページから何かを受け取る口が無い", () => {
    expect(read("sw.js")).not.toMatch(/["'`]message["'`]|onmessage|localStorage|indexedDB/);
  });

  it("字の形の使用条件の文を添え、古い形式（woff）は配らない", () => {
    for (const name of ["mochiy-pop-one", "zen-maru-gothic"])
      expect(read(`licenses/${name}.txt`)).toContain("SIL OPEN FONT LICENSE Version 1.1");
    expect(all().filter((p) => p.endsWith(".woff"))).toEqual([]);
    expect(existsSync(join(dist, "assets"))).toBe(true);
  });
});

describe("字の範囲の読み取り", () => {
  it("1 字、範囲、? の形を読む", () => {
    const css =
      '@font-face{font-family:"A B";src:url(./x-1.woff2)format("woff2");unicode-range:U+3042,u+3041-3096,U+30??}';
    expect(fontFiles(css, "assets/index.css")).toEqual([
      {
        family: "A B",
        path: "assets/x-1.woff2",
        ranges: [
          [0x3042, 0x3042],
          [0x3041, 0x3096],
          [0x3000, 0x30ff],
        ],
      },
    ]);
  });

  it("読めない @font-face があれば、黙って飛ばさずに止まる", () => {
    expect(() => fontFiles("@font-face{font-family:A;src:url(x.woff2)}", "a.css")).toThrow(
      "@font-face を読めません",
    );
  });
});
