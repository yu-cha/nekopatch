// 通信なしで開けることを、本物のブラウザ（Chromium）で確かめる（変更提案 add-offline、判断 fa92）。
// 使い方: just check-offline（CHROMIUM に Chromium の場所を入れて実行する）
//
// GitHub Pages と同じ並び（/nekopatch/、/nekopatch/preview/、/ballsort/）と返事（10 分の控え、ETag）の
// サーバーをこのマシンの中に立て、通信なしは、サーバーを本当に止めて作る。
// 新しい版は、題名と中身を変えてビルドしたものに入れ替えて作る。
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { type BrowserContext, chromium, type Page } from "playwright-core";
import { build } from "vite";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

/** GitHub Pages の代わり。mode で、普通・返事をしない・壊れている、を切り替える */
class Site {
  readonly root: string;
  mode: "normal" | "silent" | "broken" = "normal";
  /** ここに入れた場所は 404 にする */
  readonly missing = new Set<string>();
  /** 頼まれた場所。仕組みが取り置きを試したかを見るのに使う */
  readonly requested = new Set<string>();
  port = 0;
  private server: Server | null = null;

  constructor(root: string) {
    this.root = root;
  }

  async up(): Promise<void> {
    const server = createServer((req, res) => {
      this.requested.add(new URL(req.url ?? "/", "http://x").pathname);
      if (this.mode === "silent") return;
      if (this.mode === "broken") return void res.writeHead(503).end("broken");
      const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
      const file = join(this.root, path.endsWith("/") ? `${path}index.html` : path);
      if (this.missing.has(path) || !existsSync(file)) return void res.writeHead(404).end("404");
      const body = readFileSync(file);
      const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
      const headers = {
        "content-type": TYPES[extname(file)] ?? "application/octet-stream",
        "cache-control": "max-age=600",
        etag,
        vary: "Accept-Encoding",
      };
      if (req.headers["if-none-match"] === etag) return void res.writeHead(304, headers).end();
      res.writeHead(200, headers).end(body);
    });
    await new Promise<void>((done) => server.listen(this.port, "127.0.0.1", done));
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
  }

  /** 通信なし。つながっているものも切る */
  async down(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (server === null) return;
    const closed = new Promise<void>((done) => server.close(() => done()));
    server.closeAllConnections();
    await closed;
  }

  url(path: string): string {
    return `http://127.0.0.1:${this.port}${path}`;
  }
}

/** 版の名前（label）を題名と中身に入れてビルドする */
async function buildSite(outDir: string, mode: "production" | "trial", label: string) {
  await build({
    mode,
    logLevel: "error",
    build: { outDir, emptyOutDir: true },
    plugins: [
      {
        name: "label",
        transform: (code, id) =>
          id.endsWith("/src/ui/web/main.ts")
            ? `${code}\ndocument.documentElement.dataset.version = ${JSON.stringify(label)};`
            : null,
        transformIndexHtml: (html) => html.replace(/<title>[^<]*/, `<title>${label}`),
      },
    ],
  });
}

let failures = 0;
const started = Date.now();
function check(what: string, ok: boolean, detail: unknown = ""): void {
  if (!ok) failures++;
  console.log(
    `${((Date.now() - started) / 1000).toFixed(1).padStart(5)}s ${ok ? "OK  " : "NG  "}${what}${ok ? "" : `: ${JSON.stringify(detail)}`}`,
  );
}

const cacheNames = (page: Page) => page.evaluate(async () => (await caches.keys()).sort());
const versionOf = (page: Page) =>
  page.evaluate(() => [document.title, document.documentElement.dataset.version]);

/** 条件が満たされるまで待つ。満たされなければ false。上限は、マシンが混んでいるときのために長めにする */
async function until(condition: () => Promise<boolean>, ms = 60_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await condition().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function open(context: BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage();
  // プログラムは、この時点で動き終えている（読み込みの全部が終わるのは待たない）
  await page.goto(url, { waitUntil: "domcontentloaded" });
  return page;
}

/** 新しいタブで開き、題名とプログラムの版を見て閉じる */
async function versionAt(context: BrowserContext, url: string): Promise<unknown[]> {
  const page = await open(context, url);
  try {
    return await versionOf(page);
  } finally {
    await page.close();
  }
}

async function main(): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "nekopatch-offline-check-"));
  const site = new Site(join(work, "site"));
  const versions = { main1: "本物1", main2: "本物2", trial1: "確かめ用1" };
  await Promise.all([
    buildSite(join(work, "main1"), "production", versions.main1),
    buildSite(join(work, "main2"), "production", versions.main2),
    buildSite(join(work, "trial1"), "trial", versions.trial1),
  ]);
  const publish = (name: "main1" | "main2") => {
    rmSync(join(site.root, "nekopatch"), { recursive: true, force: true });
    cpSync(join(work, name), join(site.root, "nekopatch"), { recursive: true });
    cpSync(join(work, "trial1"), join(site.root, "nekopatch/preview"), { recursive: true });
  };
  publish("main1");
  mkdirSync(join(site.root, "ballsort"), { recursive: true });
  writeFileSync(join(site.root, "ballsort/index.html"), "<!doctype html><title>ballsort</title>");
  await site.up();

  const context = await chromium.launchPersistentContext(join(work, "profile"), {
    executablePath: process.env.CHROMIUM ?? "chromium",
    viewport: { width: 384, height: 800 },
    args: ["--disable-gpu", "--disable-extensions", "--disable-background-networking"],
  });
  const problems: string[] = [];
  context.on("weberror", (e) => problems.push(e.error().message));
  context.on("console", (m) => {
    if (/Content Security Policy/.test(m.text())) problems.push(m.text());
  });

  try {
    const main = site.url("/nekopatch/");
    const trial = site.url("/nekopatch/preview/");

    // ボールソートの取り置きと、今までの記録があるところから始める
    const other = await open(context, site.url("/ballsort/"));
    const history = JSON.stringify([{ at: 1766500000000, n: 8, d: 2, t: 205, h: 0 }]);
    await other.evaluate(async (value) => {
      const cache = await caches.open("ballsort-abc");
      await cache.put("./", new Response("ballsort"));
      localStorage.setItem("nekopatch-history-v1", value);
      localStorage.setItem("ballSortSave", "x");
    }, history);
    const savedHistory = () => other.evaluate(() => localStorage.getItem("nekopatch-history-v1"));

    // 通信なしにする。ブラウザの控え（10 分）も消す。控えが残っていると、取り置きが効いていなくても
    // 控えから読めてしまい、10 分過ぎたら開けない、という壊れに気づけない（取り置きは、消しても残る）
    const devtools = await context.newCDPSession(other);
    const goOffline = async () => {
      await site.down();
      await devtools.send("Network.clearBrowserCache");
    };

    // 1. 一度開く
    const first = await open(context, main);
    const stored = await until(
      async () =>
        (await cacheNames(first)).filter((n) => n.startsWith("nekopatch-main-v-")).length === 1 &&
        (await first.evaluate(() => navigator.serviceWorker.controller !== null)),
    );
    check("一度開くと、取り置きができ、仕組みが動き始める", stored, await cacheNames(first));
    const size = await first.evaluate(async () => {
      const name = (await caches.keys()).find((n) => n.startsWith("nekopatch-main-v-")) ?? "";
      const cache = await caches.open(name);
      const all = await Promise.all(
        (await cache.matchAll()).map(async (r) => (await r.blob()).size),
      );
      return { files: all.length, bytes: all.reduce((a, b) => a + b, 0) };
    });
    console.log(`     取り置き: ${size.files} ファイル、${(size.bytes / 1e6).toFixed(2)}MB`);
    const [mainCache] = (await cacheNames(first)).filter((n) => n.startsWith("nekopatch-main-v-"));
    // 備考に書いた珍しい字。先に取っておく一覧には無い字を、一度出す
    const rareFont = (page: Page) =>
      page.evaluate(async () => {
        const faces = await document.fonts.load("500 16px 'Zen Maru Gothic'", "鬱").catch(() => []);
        return faces.length > 0 && faces.every((face) => face.status === "loaded");
      });
    const rareKept = () =>
      other.evaluate(async () => {
        const cache = await caches.open("nekopatch-main-fonts");
        return (await cache.keys()).length;
      });
    check(
      "珍しい字の形は、先に取っておかず、一度出したら取っておく",
      (await rareKept()) === 0 &&
        (await rareFont(first)) &&
        (await until(async () => (await rareKept()) === 1)),
      await rareKept(),
    );
    await first.close();

    // 2. 通信なしで開いて遊ぶ
    await goOffline();
    const offline = await context.newPage();
    const failed: string[] = [];
    offline.on("requestfailed", (r) => failed.push(r.url()));
    await offline.goto(`${main}?openExternalBrowser=1`);
    check(
      "通信なしで、送られたリンクの形でも開く",
      (await versionOf(offline)).join() === "本物1,本物1",
      await versionOf(offline),
    );
    for (const size of ["6", "8"]) {
      await offline.selectOption("#size", size);
      if (
        !(await until(
          async () => (await offline.locator("#board > *").count()) === Number(size) ** 2,
        ))
      )
        await offline.click("#newBtn");
      check(
        `通信なしで ${size}×${size} の新しい問題ができる`,
        await until(
          async () => (await offline.locator("#board > *").count()) === Number(size) ** 2,
        ),
        await offline.locator("#board > *").count(),
      );
    }
    check(
      "通信なしで、問題作りの部品が動いている",
      offline.workers().some((worker) => worker.url().includes("/assets/worker-")),
      offline.workers().map((worker) => worker.url()),
    );
    // 隠れている文（クリアの画面など）も含めた、ページの全部の文で確かめる
    const fonts = await offline.evaluate(() =>
      Promise.all(
        [
          "400 24px 'Mochiy Pop One'",
          "500 16px 'Zen Maru Gothic'",
          "700 16px 'Zen Maru Gothic'",
        ].map(async (font) => {
          const faces = await document.fonts
            .load(font, document.body.textContent ?? "")
            .catch(() => []);
          return faces.length > 0 && faces.every((face) => face.status === "loaded");
        }),
      ),
    );
    check("通信なしで、画面の字の形がそろう", fonts.length === 3 && fonts.every(Boolean), fonts);
    check("通信なしで、読めなかったファイルが無い", failed.length === 0, failed);
    check(
      "通信なしで開いても、今までの記録がそのまま",
      (await savedHistory()) === history,
      await savedHistory(),
    );
    await offline.close();

    // 3. 本物の仕組みが動いているところで、確かめ用を開く
    await site.up();
    const trialPage = await open(context, trial);
    check(
      "確かめ用のページは、確かめ用の版が出る",
      (await versionOf(trialPage)).join() === "確かめ用1,確かめ用1",
      await versionOf(trialPage),
    );
    const both = await until(async () => {
      const names = await cacheNames(trialPage);
      return (
        names.some((n) => n.startsWith("nekopatch-preview-v-")) &&
        (await trialPage.evaluate(
          () => navigator.serviceWorker.controller?.scriptURL.includes("/preview/sw.js") ?? false,
        ))
      );
    });
    check("確かめ用には、確かめ用の仕組みが付く", both, await cacheNames(trialPage));
    check(
      "本物とボールソートの取り置きが残っている",
      (await cacheNames(trialPage)).filter((n) => n === "ballsort-abc" || n === mainCache)
        .length === 2,
      await cacheNames(trialPage),
    );
    await trialPage.close();
    await goOffline();
    check(
      "通信なしで、本物と確かめ用がそれぞれの版で開く",
      (await versionAt(context, trial)).join() === "確かめ用1,確かめ用1" &&
        (await versionAt(context, main)).join() === "本物1,本物1",
    );
    await site.up();

    // 4. サーバーが変
    site.mode = "broken";
    check("サーバーが壊れていても開く", (await versionAt(context, main))[0] === "本物1");
    site.mode = "silent";
    const slow = await open(context, main);
    // ブラウザの計測で、読み込みを頼んでからページが返るまで（マシンの混み具合に左右されにくい）
    const waited = await slow.evaluate(() => {
      const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
      return entry === undefined ? 0 : Math.round(entry.responseStart - entry.fetchStart);
    });
    check("返事が無くても、取り置きで開く", (await versionOf(slow))[0] === versions.main1);
    check(`返事を待つのは 3 秒ほど（${waited}ms）`, waited >= 2900 && waited < 5000, waited);
    await slow.close();
    // 返事をしなかったつながりが残っていると、ブラウザが次の読み込みを待たせるので、切ってから進む
    await site.down();
    site.mode = "normal";
    await site.up();

    // 5. 新しい版。前の版のページの控えを、ブラウザに持たせてから入れ替える
    await (await open(context, main)).close();
    /** 新しい版の取り置きを試して、失敗し、前の版が残ったか。icon-512.png を頼むのは、取り置きだけ */
    const refused = async (page: Page): Promise<boolean> => {
      const tried = await until(async () => site.requested.has("/nekopatch/icon-512.png"));
      const settled = await until(() =>
        page.evaluate(async () => {
          const registration = await navigator.serviceWorker.getRegistration();
          return registration?.installing === null && registration.waiting === null;
        }),
      );
      // 誤って入れ替わるなら、このすぐあと
      await new Promise((r) => setTimeout(r, 1000));
      return tried && settled && (await cacheNames(page)).includes(mainCache ?? "");
    };

    // 5-1. ファイルが 1 つ足りない配信
    publish("main2");
    site.missing.add("/nekopatch/icon-512.png");
    site.requested.clear();
    const partial = await open(context, main);
    check(
      "新しい版が、開いた 1 回目に出る",
      (await versionOf(partial)).join() === "本物2,本物2",
      await versionOf(partial),
    );
    check(
      "ファイルが足りない版は、取り置きを試して断る",
      await refused(partial),
      await cacheNames(partial),
    );
    await partial.close();
    await goOffline();
    check(
      "新しい版がそろわなければ、通信なしでは前の版が開く",
      (await versionAt(context, main)).join() === "本物1,本物1",
    );
    await site.up();
    site.missing.clear();

    // 5-2. ページだけ前の版のままの配信（配信の入れ替わりの途中）
    cpSync(join(work, "main1/index.html"), join(site.root, "nekopatch/index.html"));
    site.requested.clear();
    const mixed = await open(context, main);
    check(
      "中身が食い違う版は、取り置きを試して断る",
      await refused(mixed),
      await cacheNames(mixed),
    );
    await mixed.close();
    await goOffline();
    check(
      "中身が食い違っても、通信なしでは前の版が開く",
      (await versionAt(context, main)).join() === "本物1,本物1",
    );
    await site.up();

    // 5-3. 全部そろった配信
    publish("main2");
    const updated = await open(context, main);
    const replaced = await until(async () => {
      const names = (await cacheNames(updated)).filter((n) => n.startsWith("nekopatch-main-v-"));
      return names.length === 1 && names[0] !== mainCache;
    });
    check("そろえば、取り置きが新しい版だけになる", replaced, await cacheNames(updated));
    check(
      "ボールソートと確かめ用の取り置きは残っている",
      (await cacheNames(updated)).filter(
        (n) => n === "ballsort-abc" || n.startsWith("nekopatch-preview-v-"),
      ).length === 2,
      await cacheNames(updated),
    );
    await updated.close();
    await goOffline();
    check("通信なしで、新しい版が開く", (await versionAt(context, main)).join() === "本物2,本物2");
    const rare = await open(context, main);
    check("版が替わっても、通信なしで珍しい字の形が出る", await rareFont(rare));
    await rare.close();
    check(
      "版が替わっても、今までの記録がそのまま",
      (await savedHistory()) === history,
      await savedHistory(),
    );
    check(
      "ボールソートの記録もそのまま",
      (await other.evaluate(() => localStorage.getItem("ballSortSave"))) === "x",
    );
    await site.up();

    // 6. 本物を配信し直して、確かめ用が無くなったとき
    rmSync(join(site.root, "nekopatch/preview"), { recursive: true });
    const gone = await context.newPage();
    const answer = await gone.goto(trial);
    check(
      "確かめ用が無くなったら、古い版ではなく 404 が出る",
      answer?.status() === 404,
      answer?.status(),
    );
    check(
      "ページの決まり（CSP）の違反と、プログラムのエラーが無い",
      problems.length === 0,
      problems,
    );
  } finally {
    await context.close();
    await site.down();
    rmSync(work, { recursive: true, force: true });
  }
  if (failures > 0) {
    console.error(`${failures} 件が NG`);
    process.exit(1);
  }
  console.log("通信なしの確かめ: すべて OK");
}

await main();
