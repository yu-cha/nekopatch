// ビルドしたものを gh-pages ブランチに積んで送る。GitHub Pages は gh-pages の最上位を配信する（判断 ecf8）。
// GitHub Actions は使わない（~/git/knowledge/decisions の f92f）。
//
// 使い方:
//   node scripts/deploy.ts main    本物。origin/main をビルドし、gh-pages の最上位に置く（preview/ は消える）
//   node scripts/deploy.ts trial   確かめ用。今のコミット（HEAD）を --mode trial でビルドし、gh-pages の preview/ だけを置き換える
//
// 作業ツリーには触れない。ソースは git archive で一時的な場所に取り出し、そこでビルドする。
// gh-pages の木は、一時的な索引（GIT_INDEX_FILE）で組み立てる。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { offlineFiles, TRIAL_DIR } from "./offline-build.ts";

export const PAGES_BRANCH = "gh-pages";
export const SITE = "https://yu-cha.github.io/nekopatch/";

/** 送ってから反映されるまで待つ時間と、確かめる間隔 */
const PUBLISH_WAIT_MS = 10 * 60_000;
const PUBLISH_CHECK_MS = 10_000;

export type Git = (args: string[], options?: { index?: string; input?: Buffer }) => string;

/**
 * git の場所や索引を指す環境変数（GIT_DIR、GIT_WORK_TREE、GIT_INDEX_FILE など）を除いた環境。
 * git のフック（コミット前の検査）の中では、git がこれらを設定して渡してくる。そのまま受け継ぐと、
 * cwd ではなくフックのリポジトリを操作してしまう（2026-10-22、テストの git init が本物のリポジトリを
 * 作業ツリーの無い設定 core.bare = true に書き換えた）
 */
export function cleanGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("GIT_")));
}

export function gitIn(cwd: string): Git {
  return (args, options = {}) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      input: options.input,
      env: {
        ...cleanGitEnv(process.env),
        ...(options.index === undefined ? {} : { GIT_INDEX_FILE: options.index }),
      },
      stdio: ["pipe", "pipe", "inherit"],
    }).trim();
}

/** dir の中身（隠しファイルも含む）を木にする */
export function treeFromDir(git: Git, dir: string, scratch: string): string {
  const index = join(scratch, "index-dist");
  git(["read-tree", "--empty"], { index });
  git(["--work-tree", dir, "add", "--all", "--force", "."], { index });
  return git(["write-tree"], { index });
}

/** base の木の prefix/ を、tree に置き換えた木（ほかの場所はそのまま） */
export function replaceDir(
  git: Git,
  base: string,
  prefix: string,
  tree: string,
  scratch: string,
): string {
  const index = join(scratch, "index-pages");
  git(["read-tree", base], { index });
  git(["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", prefix], { index });
  git(["read-tree", `--prefix=${prefix}/`, tree], { index });
  return git(["write-tree"], { index });
}

function build(git: Git, commit: string, mode: "main" | "trial", scratch: string): string {
  const src = join(scratch, "src");
  execFileSync("mkdir", ["-p", src]);
  const archive = execFileSync("git", ["archive", "--format=tar", commit], {
    env: cleanGitEnv(process.env),
    cwd: git(["rev-parse", "--show-toplevel"]),
    maxBuffer: 1 << 30,
  });
  execFileSync("tar", ["-x", "-C", src], { input: archive });
  const run = (cmd: string, args: string[]) =>
    execFileSync(cmd, args, { cwd: src, stdio: ["ignore", "inherit", "inherit"] });
  run("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"]);
  run("npx", ["vite", "build", ...(mode === "trial" ? ["--mode", "trial"] : [])]);
  return join(src, "dist");
}

export type Download = (url: string) => Promise<{ status: number; body: Uint8Array }>;
/** 配信したはずのファイル。path は site からの場所（ページは "./"） */
export type Expected = { path: string; integrity: string };

const integrityOf = (body: Uint8Array) =>
  `sha256-${createHash("sha256").update(body).digest("base64")}`;

/**
 * 公開された場所から取り、配信したものと違うファイルを返す。
 * 1 つでも違うと、スマホの取り置き（offline）は失敗し、通信なしで古い版が開き続ける。
 * 通信があれば遊べて誰も気づかないので、ここで確かめる（変更提案 add-offline の設計レビュー 7）
 */
export async function publishedProblems(
  site: string,
  expected: readonly Expected[],
  download: Download,
): Promise<string[]> {
  const results = await Promise.all(
    expected.map(async ({ path, integrity }) => {
      const url = new URL(path, site).href;
      // 通信が一時的に切れても、配信は済んでいるので、例外で止めずに「違う」として扱う（次の確かめでやり直す）
      const answer = await download(url).catch((error: unknown) => String(error));
      if (typeof answer === "string") return `${url}: ${answer}`;
      const { status, body } = answer;
      if (status !== 200) return `${url}: ${status}`;
      return integrityOf(body) === integrity ? null : `${url}: 中身が配信したものと違います`;
    }),
  );
  return results.filter((problem) => problem !== null);
}

export interface PublishPorts {
  readonly download: Download;
  now(): number;
  sleep(ms: number): Promise<unknown>;
}

/** 反映を待って確かめる。時間内にそろわなければ、違うファイルを返す */
export async function waitForPublish(
  site: string,
  sw: Expected,
  files: readonly Expected[],
  { download, now, sleep }: PublishPorts,
): Promise<string[]> {
  const end = now() + PUBLISH_WAIT_MS;
  for (;;) {
    // 反映されるまでは sw.js だけを見る（ファイルは 100 個ほどある）
    let problems = await publishedProblems(site, [sw], download);
    if (problems.length === 0) problems = await publishedProblems(site, files, download);
    if (problems.length === 0 || now() >= end) return problems;
    await sleep(PUBLISH_CHECK_MS);
  }
}

/** 公開された場所を、dist/ と比べる。違えば、終わりの値を失敗にする */
async function checkPublished(dist: string, site: string): Promise<void> {
  console.log(site);
  console.log("反映を待って、公開されたファイルがそろっているかを確かめます（最大 10 分）");
  const sw = { path: "sw.js", integrity: integrityOf(readFileSync(join(dist, "sw.js"))) };
  const problems = await waitForPublish(site, sw, offlineFiles(dist), {
    download: async (url) => {
      const response = await fetch(url, { cache: "no-cache" });
      return { status: response.status, body: new Uint8Array(await response.arrayBuffer()) };
    },
    now: Date.now,
    sleep,
  });
  if (problems.length > 0) {
    console.error(`公開されたファイルが、配信したものと違います:\n${problems.join("\n")}`);
    process.exitCode = 1;
  } else console.log("公開されたファイルは、すべて配信したものと同じです");
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode !== "main" && mode !== "trial")
    throw new Error("使い方: node scripts/deploy.ts main | trial");
  const git = gitIn(process.cwd());
  git(["fetch", "--quiet", "origin", "main", PAGES_BRANCH]);
  const remotePages = `origin/${PAGES_BRANCH}`;
  const parent = git(["rev-parse", "--verify", remotePages]);
  const commit = git(["rev-parse", "--verify", mode === "main" ? "origin/main" : "HEAD"]);
  if (mode === "trial" && git(["status", "--porcelain"]) !== "")
    console.warn("注意: コミットしていない変更は、確かめ用の版に入りません");

  const scratch = mkdtempSync(join(tmpdir(), "nekopatch-deploy-"));
  try {
    const dist = build(git, commit, mode, scratch);
    const site = mode === "main" ? SITE : `${SITE}${TRIAL_DIR}/`;
    const distTree = treeFromDir(git, dist, scratch);
    const tree =
      mode === "main"
        ? distTree
        : replaceDir(git, `${remotePages}^{tree}`, TRIAL_DIR, distTree, scratch);
    if (tree === git(["rev-parse", `${remotePages}^{tree}`])) {
      console.log("配信の中身は変わりません。送りませんでした");
      // 前の配信のあとの確かめが失敗していることがあるので、確かめだけはする
      await checkPublished(dist, site);
      return;
    }
    const what = mode === "main" ? "本物" : `確かめ用（${TRIAL_DIR}/）`;
    const message = [
      `配信: ${what} ${commit.slice(0, 7)}`,
      "",
      `${mode === "main" ? "origin/main" : "作業ブランチ"} の ${commit} をビルドしたもの（scripts/deploy.ts ${mode}）。`,
      "",
      "Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>",
    ].join("\n");
    const pagesCommit = git(["commit-tree", tree, "-p", parent, "-F", "-"], {
      input: Buffer.from(message),
    });
    git(["update-ref", `refs/heads/${PAGES_BRANCH}`, pagesCommit]);
    execFileSync("git", ["push", "origin", `${PAGES_BRANCH}:${PAGES_BRANCH}`], {
      env: cleanGitEnv(process.env),
      stdio: ["ignore", "inherit", "inherit"],
    });
    console.log(
      `${what}を ${PAGES_BRANCH} に送りました（${pagesCommit.slice(0, 7)}）。数分で反映されます`,
    );
    await checkPublished(dist, site);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
