// クリアした直後に Chrome が急に終わっても記録が残ることを、本物のブラウザ（Chromium）で確かめる
// （変更提案 keep-last-clear、判断 9fba）。
// 使い方: just check-crash（CHROMIUM に Chromium の場所を入れて実行する）
//   比べる: node scripts/crash-check.ts <ビルドしたフォルダ>
//   渡したビルドで、急に終わったあとに何が残るかを出すだけにする（直す前の版で消えることを見るため）
//
// 急に終わるのは、Chromium の全部のプロセスを SIGKILL して作る。Chromium が先に localStorage を書いてしまうと
// 巻き戻りが起きず、直っていなくても「残った」になるので、ゲームでない場所を開いて、本当に巻き戻ったかを先に見る。
// 巻き戻らなければ、やり直す。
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

function launchProfile(profile: string): Promise<BrowserContext> {
  return chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROMIUM ?? "chromium",
    viewport: { width: 400, height: 900 },
    args: ["--disable-gpu", "--disable-extensions", "--disable-background-networking"],
  });
}

async function open(profile: string, url: string): Promise<Browser> {
  const context = await launchProfile(profile);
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

/** ゲームを動かさずに、スマホに書かれていた記録の件数を見る（同じ住所の、ファイルの無い場所を開く） */
async function clearsOnDisk(profile: string, url: string, prefix = "nekopatch-"): Promise<number> {
  const context = await launchProfile(profile);
  const page = await context.newPage();
  await page.goto(new URL("/none", url).href);
  const count = await page.evaluate(
    (key) => (JSON.parse(localStorage.getItem(key) ?? "[]") as unknown[]).length,
    `${prefix}history-v1`,
  );
  await context.close();
  return count;
}

/** 控えの件数 */
function changesIn(page: Page, name = "nekopatch-changes"): Promise<number> {
  return page.evaluate(async (database) => {
    const db = await new Promise<IDBDatabase>((done, fail) => {
      const q = indexedDB.open(database);
      q.onsuccess = () => done(q.result);
      q.onerror = () => fail(q.error);
    });
    const [store = ""] = [...db.objectStoreNames];
    const count = await new Promise<number>((done) => {
      const q = db.transaction(store).objectStore(store).count();
      q.onsuccess = () => done(q.result);
    });
    db.close();
    return count;
  }, name);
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

const TRIES = 3;
/** 新しいプロフィールで run をする。巻き戻りが起きなかった（false）ら、やり直す */
async function attempt(what: string, run: (dir: string) => Promise<boolean>): Promise<void> {
  for (let i = 0; i < TRIES; i++) {
    const dir = mkdtempSync(join(tmpdir(), "nekopatch-crash-check-"));
    try {
      if (await run(dir)) return;
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
  report(what, false, `${TRIES} 回とも巻き戻りが起きず、確かめられなかった`);
}

/** plays 問クリアして、wait ミリ秒後に急に終わらせ、開き直して比べる */
function crashAfterClear(url: string, plays: number, wait: number, gap: number): Promise<void> {
  const what = `${plays} 問クリアし、${wait / 1000} 秒後に急に終わっても、記録が残る`;
  return attempt(what, async (dir) => {
    const a = await open(dir, url);
    await a.page.selectOption("#size", "6");
    for (let i = 0; i < plays; i++) {
      if (i > 0) await a.page.click("#winNext");
      await clearOne(a.page, undefined, gap);
    }
    const before = await saved(a.page);
    await sleep(wait);
    await a.kill();
    if ((await clearsOnDisk(dir, url)) >= plays) return false;
    const b = await open(dir, url);
    const after = await saved(b.page);
    report(
      what,
      before.clears === plays &&
        after.clears === plays &&
        after.boards === plays &&
        after.solved === plays &&
        after.cats === 0 &&
        b.problems.length === 0,
      { after, problems: b.problems },
    );
    await b.context.close();
    return true;
  });
}

/** 備考を書いた直後 */
function crashAfterMemo(url: string): Promise<void> {
  const what = "クリアして備考を書いた 0.5 秒後に急に終わっても、備考が残る";
  return attempt(what, async (dir) => {
    const a = await open(dir, url);
    await a.page.selectOption("#size", "6");
    await clearOne(a.page, undefined, 50);
    await a.page.fill("#winMemo", "左下で迷った");
    await a.page.click("#winSave");
    await sleep(500);
    await a.kill();
    if ((await clearsOnDisk(dir, url)) > 0) return false;
    const b = await open(dir, url);
    const after = await saved(b.page);
    report(what, after.memos.join() === "左下で迷った", after);
    await b.context.close();
    return true;
  });
}

/** 記録を全部消した直後（消す前の記録は、ふつうに閉じてスマホに書いておく）と、古い控えの片付け */
function crashAfterErase(url: string): Promise<void> {
  const what = "記録を全部消した 0.5 秒後に急に終わっても、消した記録は戻らない";
  return attempt(what, async (dir) => {
    const a = await open(dir, url);
    await a.page.selectOption("#size", "6");
    await clearOne(a.page, undefined, 50);
    await a.context.close();
    const b = await open(dir, url);
    await b.page.click("#recBtn");
    await b.page.click("#recClear");
    await b.page.click("#recClearYes");
    await sleep(500);
    const kept = await changesIn(b.page);
    await b.kill();
    if ((await clearsOnDisk(dir, url)) !== 1) return false;
    const c = await open(dir, url);
    const after = await saved(c.page);
    report(what, after.clears === 0 && after.boards === 0, after);
    report("全部消すと、消す前の控えも捨てる", kept === 1, kept);

    // もう 1 問クリアし、「全部消した」の印を 8 日前にして開き直す
    await clearOne(c.page, undefined, 50);
    await sleep(500);
    const full = await changesIn(c.page);
    await c.page.evaluate(() => {
      const ledger = JSON.parse(localStorage.getItem("nekopatch-ledger-v1") ?? "null");
      // 最後の印が、今のクリア
      for (const id of Object.keys(ledger.applied).slice(0, -1))
        ledger.applied[id] -= 8 * 24 * 60 * 60 * 1000;
      localStorage.setItem("nekopatch-ledger-v1", JSON.stringify(ledger));
    });
    await c.page.reload();
    await c.page.locator("#board > *").first().waitFor();
    await sleep(500);
    const left = [full, await changesIn(c.page), (await saved(c.page)).clears];
    report("7 日を過ぎた控えだけを片付け、記録は変わらない", left.join() === "2,1,1", left);
    await c.context.close();
    return true;
  });
}

/** 確かめ用のページ。本物の記録と控えに触らないこと */
function trialIsSeparate(url: string, trial: string): Promise<void> {
  const what = "確かめ用のページでも、クリアの直後に急に終わって記録が残る";
  const prefix = "nekopatch-preview-";
  return attempt(what, async (dir) => {
    const a = await open(dir, url);
    await a.page.selectOption("#size", "6");
    await clearOne(a.page, undefined, 50);
    await a.context.close();
    /** 本物の、記録のキーの値と、控えの件数 */
    const real = async (page: Page) => [
      await changesIn(page),
      await page.evaluate(() =>
        Object.entries(localStorage)
          .filter(([k]) => k.startsWith("nekopatch-") && !k.startsWith("nekopatch-preview-"))
          .sort(),
      ),
    ];
    const b = await open(dir, trial);
    const before = JSON.stringify(await real(b.page));
    await b.page.selectOption("#size", "6");
    await clearOne(b.page, prefix, 50);
    await sleep(500);
    await b.kill();
    if ((await clearsOnDisk(dir, trial, prefix)) > 1) return false;
    const c = await open(dir, trial);
    const after = await saved(c.page, prefix);
    const times = await c.page.locator("#trialTimes").textContent();
    const databases = await c.page.evaluate(async () =>
      (await indexedDB.databases()).map((d) => d.name).sort(),
    );
    report(what, after.clears === 2 && after.notice !== "", { after, times });
    report(
      "確かめ用のページは、本物の記録と控えに触らない",
      JSON.stringify(await real(c.page)) === before &&
        databases.join() === "nekopatch-changes,nekopatch-preview-changes",
      databases,
    );
    await c.context.close();
    return true;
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
    // 同時に動かしすぎると、遅くなって巻き戻りが起きず、控えを読むのも間に合わなくなる。2 つずつにする
    const jobs = [
      // 1 匹ごとに間を空けて解くと、途中の盤面がスマホに書かれ、そこに巻き戻る
      () => crashAfterClear(url, 1, 300, 1200),
      () => crashAfterClear(url, 2, 500, 50),
      ...(only === undefined
        ? [
            () => crashAfterErase(url),
            () => trialIsSeparate(url, site.url("/nekopatch/preview/")),
            () => crashAfterMemo(url),
          ]
        : [() => crashAfterClear(url, 1, 3000, 1200)]),
    ];
    const lane = async () => {
      for (let job = jobs.shift(); job !== undefined; job = jobs.shift()) await job();
    };
    await Promise.all([lane(), lane()]);
  } finally {
    await site.down();
    rmSync(work, { recursive: true, force: true });
  }
  if (only === undefined && failures > 0) process.exitCode = 1;
}

await main();
