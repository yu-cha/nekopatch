// クリアした直後に Chrome が急に終わっても記録が残ることを、本物のブラウザ（Chromium）で確かめる
// （変更提案 keep-last-clear、判断 9fba）。
// 使い方: just check-crash（CHROMIUM に Chromium の場所を入れて実行する）
//   比べる: node scripts/crash-check.ts <ビルドしたフォルダ>
//   渡したビルドで、急に終わったあとに何が残るかを出すだけにする（直す前の版で消えることを見るため）
//
// 急に終わるのは、Chromium の全部のプロセスを SIGKILL して作る。
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrowserContext, chromium, type Page } from "playwright-core";
import { build } from "vite";
import { Site } from "./pages-site.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const only = process.argv[2];

let failures = 0;
function report(what: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++;
  console.log(`${ok ? "OK  " : "NG  "}${what}: ${JSON.stringify(detail)}`);
}

interface Browser {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly problems: string[];
  /** 急に終わらせる */
  kill(): Promise<void>;
}

async function open(profile: string, url: string): Promise<Browser> {
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROMIUM ?? "chromium",
    viewport: { width: 400, height: 900 },
    args: ["--disable-gpu", "--disable-extensions", "--disable-background-networking"],
  });
  const problems: string[] = [];
  context.on("weberror", (e) => problems.push(e.error().message));
  context.on("console", (m) => {
    if (/Content Security Policy/.test(m.text())) problems.push(m.text());
  });
  const page = await context.newPage();
  page.on("dialog", (d) => void d.accept());
  await page.goto(url);
  await page.locator("#board > *").first().waitFor();
  return {
    context,
    page,
    problems,
    async kill() {
      const gone = new Promise((r) => context.once("close", r));
      // 名前は、この確かめだけが使う一時フォルダなので、ほかの Chromium は巻き込まない
      spawnSync("pkill", ["-KILL", "-f", `user-data-dir=${profile}`]);
      await gone;
      await sleep(500);
    },
  };
}

/** 保存してある記録など。prefix は、本物が nekopatch-、確かめ用が nekopatch-preview- */
function saved(page: Page, prefix = "nekopatch-") {
  return page.evaluate((p) => {
    const read = (name: string) => JSON.parse(localStorage.getItem(`${p}${name}`) ?? "null");
    const game = read("v1");
    return {
      clears: (read("history-v1") ?? []).length as number,
      boards: Object.keys(read("boards-v1") ?? {}).length,
      memos: Object.values(read("notes-v1") ?? {}).map((n) => (n as { memo?: string }).memo ?? ""),
      solved: (game?.solvedCount ?? 0) as number,
      cats: ((game?.st ?? []) as number[]).filter((v) => v === 2).length,
      notice: document.getElementById("restoredNote")?.textContent ?? "",
    };
  }, prefix);
}

/** 6×6 を 1 問、答えのとおりに猫を置いてクリアする。gap は 1 匹ごとに空ける時間 */
async function clearOne(page: Page, prefix = "nekopatch-", gap = 1200): Promise<void> {
  const key = `${prefix}v1`;
  await page.waitForFunction((k) => {
    const g = JSON.parse(localStorage.getItem(k) ?? "null");
    return g?.P?.N === 6 && g.won === false;
  }, key);
  const cats = await page.evaluate(
    (k) => JSON.parse(localStorage.getItem(k) ?? "null").P.cats as number[],
    key,
  );
  for (const [row, col] of cats.entries()) {
    const cell = page.locator("#board > *").nth(row * 6 + col);
    await cell.click();
    await cell.click();
    if (row < 5) await sleep(gap);
  }
  await page.locator("#win").waitFor({ state: "visible" });
}

async function withProfile(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "nekopatch-crash-check-"));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** plays 問クリアして、wait ミリ秒後に急に終わらせ、開き直して比べる */
function crashAfterClear(url: string, plays: number, wait: number): Promise<void> {
  return withProfile(async (dir) => {
    const a = await open(dir, url);
    await a.page.selectOption("#size", "6");
    for (let i = 0; i < plays; i++) {
      if (i > 0) await a.page.click("#winNext");
      await clearOne(a.page);
    }
    const before = await saved(a.page);
    await sleep(wait);
    await a.kill();
    const b = await open(dir, url);
    const after = await saved(b.page);
    report(
      `${plays} 問クリアし、${wait / 1000} 秒後に急に終わっても、記録が残る`,
      after.clears === before.clears &&
        after.boards === before.boards &&
        after.solved === before.solved &&
        after.cats === 0 &&
        b.problems.length === 0,
      { before, after, problems: b.problems },
    );
    await b.context.close();
  });
}

/** 備考を書いた直後 */
function crashAfterMemo(url: string): Promise<void> {
  return withProfile(async (dir) => {
    const a = await open(dir, url);
    await a.page.selectOption("#size", "6");
    await clearOne(a.page);
    await a.page.fill("#winMemo", "左下で迷った");
    await a.page.click("#winSave");
    await sleep(1000);
    await a.kill();
    const b = await open(dir, url);
    const after = await saved(b.page);
    report(
      "クリアして備考を書いた 1 秒後に急に終わっても、備考が残る",
      after.memos.join() === "左下で迷った",
      after,
    );
    await b.context.close();
  });
}

/** 記録を全部消した直後。消す前の記録は、ふつうに閉じてスマホに書かれている */
function crashAfterErase(url: string): Promise<void> {
  return withProfile(async (dir) => {
    const a = await open(dir, url);
    await a.page.selectOption("#size", "6");
    await clearOne(a.page, undefined, 50);
    await a.context.close();
    const b = await open(dir, url);
    const kept = await saved(b.page);
    await b.page.click("#recBtn");
    await b.page.click("#recClear");
    await b.page.click("#recClearYes");
    await sleep(1000);
    await b.kill();
    const c = await open(dir, url);
    const after = await saved(c.page);
    report(
      "記録を全部消した 1 秒後に急に終わっても、消した記録は戻らない",
      kept.clears === 1 && after.clears === 0 && after.boards === 0,
      { kept, after },
    );
    await c.context.close();
  });
}

/** 確かめ用のページ。本物の記録と控えに触らないこと */
function trialIsSeparate(url: string, trial: string): Promise<void> {
  return withProfile(async (dir) => {
    const a = await open(dir, url);
    await a.page.selectOption("#size", "6");
    await clearOne(a.page, undefined, 50);
    /** 本物の、記録のキーの値と、控えの件数 */
    const real = (page: Page) =>
      page.evaluate(async () => {
        const keys = Object.keys(localStorage)
          .filter((k) => k.startsWith("nekopatch-") && !k.startsWith("nekopatch-preview-"))
          .sort();
        const db = await new Promise<IDBDatabase>((done, fail) => {
          const q = indexedDB.open("nekopatch-changes");
          q.onsuccess = () => done(q.result);
          q.onerror = () => fail(q.error);
        });
        const [store = ""] = [...db.objectStoreNames];
        const count = await new Promise<number>((done) => {
          const q = db.transaction(store).objectStore(store).count();
          q.onsuccess = () => done(q.result);
        });
        db.close();
        return JSON.stringify([keys.map((k) => [k, localStorage.getItem(k)]), count]);
      });
    await a.context.close();
    const b = await open(dir, trial);
    const before = await real(b.page);
    await b.page.selectOption("#size", "6");
    await clearOne(b.page, "nekopatch-preview-");
    await b.kill();
    const c = await open(dir, trial);
    const after = await saved(c.page, "nekopatch-preview-");
    const databases = await c.page.evaluate(async () =>
      (await indexedDB.databases()).map((d) => d.name).sort(),
    );
    report(
      "確かめ用のページでも、クリアの直後に急に終わって記録が残る",
      after.clears === 2 && after.notice !== "",
      after,
    );
    report(
      "確かめ用のページは、本物の記録と控えに触らない",
      (await real(c.page)) === before &&
        databases.join() === "nekopatch-changes,nekopatch-preview-changes",
      databases,
    );
    await c.context.close();
  });
}

async function main(): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "nekopatch-crash-site-"));
  const site = new Site(join(work, "site"));
  const root = join(site.root, "nekopatch");
  if (only !== undefined) cpSync(only, root, { recursive: true });
  else {
    await build({ logLevel: "error", build: { outDir: root, emptyOutDir: true } });
    const trial = join(work, "trial");
    await build({
      mode: "trial",
      logLevel: "error",
      build: { outDir: trial, emptyOutDir: true },
    });
    cpSync(trial, join(root, "preview"), { recursive: true });
  }
  await site.up();
  const url = site.url("/nekopatch/");
  try {
    // どれも待ち時間がほとんどで、別々の Chromium なので、同時に動かす
    await Promise.all([
      crashAfterClear(url, 1, 300),
      crashAfterClear(url, 1, 3000),
      crashAfterClear(url, 2, 8000),
      ...(only === undefined
        ? [
            crashAfterMemo(url),
            crashAfterErase(url),
            trialIsSeparate(url, site.url("/nekopatch/preview/")),
          ]
        : []),
    ]);
  } finally {
    await site.down();
    rmSync(work, { recursive: true, force: true });
  }
  if (only === undefined && failures > 0) process.exitCode = 1;
}

await main();
