import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createOffline, type Offline, type OfflineBuild, PAGE_WAIT_MS } from "./worker-steps.ts";

const ORIGIN = "https://yu-cha.github.io";
const MAIN = `${ORIGIN}/nekopatch/`;
const PREVIEW = `${ORIGIN}/nekopatch/preview/`;

const integrityOf = (body: string) =>
  `sha256-${createHash("sha256").update(body).digest("base64")}`;

/** 配信元の代わり。files はアドレス → 中身 */
class Server {
  readonly files = new Map<string, string>();
  /** ブラウザの控え（GitHub Pages では 10 分）。控えを使わない頼み方でなければ、前の返事が返る */
  private readonly remembered = new Map<string, string>();
  online = true;
  status = 200;
  /** 返事をここまで待たせる */
  hold: Promise<void> = Promise.resolve();

  async fetch(request: Request): Promise<Response> {
    // 本物の控えは通信なしでも返るが、10 分で切れるので、当てにしない側で確かめる
    if (!this.online) throw new TypeError("Failed to fetch");
    await this.hold;
    if (this.status !== 200) return new Response("壊れている", { status: this.status });
    const url = request.url.replace(/[?#].*$/, "");
    const remembered = request.cache === "default" ? this.remembered.get(url) : undefined;
    const body = remembered ?? this.files.get(url);
    if (body === undefined) return new Response("ありません", { status: 404 });
    if (request.integrity !== "" && request.integrity !== integrityOf(body))
      throw new TypeError("integrity が合わない");
    this.remembered.set(url, body);
    return new Response(body);
  }
}

/** 取り置きの場所（Cache Storage）の代わり。使う分だけ */
class Shelf {
  readonly caches = new Map<string, Map<string, string>>();
  broken = false;
  private readonly server: Server;

  constructor(server: Server) {
    this.server = server;
  }

  async open(name: string): Promise<Cache> {
    if (this.broken) throw new DOMException("使えない", "SecurityError");
    const entries = this.caches.get(name) ?? new Map<string, string>();
    this.caches.set(name, entries);
    const cache: Pick<Cache, "match" | "put" | "addAll"> = {
      match: async (key) => {
        const body = entries.get(String(key));
        return body === undefined ? undefined : new Response(body);
      },
      put: async (key, response) => {
        entries.set(String(key), await response.text());
      },
      // 本物と同じく、1 つでも取れなければ、1 つも入れない
      addAll: async (requests) => {
        const got = await Promise.all(
          [...requests].map(async (request) => {
            const response = await this.server.fetch(request as Request);
            if (!response.ok) throw new TypeError(`${response.status}`);
            return [(request as Request).url, await response.text()] as const;
          }),
        );
        for (const [url, body] of got) entries.set(url, body);
      },
    };
    return cache as Cache;
  }
  async keys(): Promise<string[]> {
    return [...this.caches.keys()];
  }
  async delete(name: string): Promise<boolean> {
    return this.caches.delete(name);
  }
}

/** 版ごとのファイル。プログラムの名前は版ごとに変わる */
function release(label: string, scope = MAIN): Record<string, string> {
  return {
    [scope]: `ページ ${label}`,
    [`${scope}assets/index-${label}.js`]: `プログラム ${label}`,
    [`${scope}assets/worker-${label}.js`]: `問題作り ${label}`,
    [`${scope}icon-192.png`]: "アイコン",
  };
}

function setUp() {
  const server = new Server();
  const shelf = new Shelf(server);
  const timers: { ms: number; done: () => void }[] = [];

  function worker(label: string, scope = MAIN): Offline {
    const build: OfflineBuild = {
      prefix: scope === MAIN ? "nekopatch-main-" : "nekopatch-preview-",
      version: label,
      files: Object.entries(release(label, scope)).map(([url, body]) => ({
        path: url === scope ? "./" : url.slice(scope.length),
        integrity: integrityOf(body),
      })),
      leaveAlone: ["preview/"],
    };
    return createOffline(build, scope, {
      caches: shelf,
      fetch: (request) => server.fetch(request),
      wait: (ms) => new Promise((resolve) => timers.push({ ms, done: resolve })),
    });
  }

  return {
    server,
    shelf,
    worker,
    /** 配信元のファイルを、この版に入れ替える */
    publish(label: string, scope = MAIN) {
      for (const url of [...server.files.keys()]) {
        const mine = url.startsWith(scope) && (scope === PREVIEW || !url.startsWith(PREVIEW));
        if (mine) server.files.delete(url);
      }
      for (const [url, body] of Object.entries(release(label, scope))) server.files.set(url, body);
    },
    /** 取り置きを作り、全部そろったら入れ替わる（ブラウザがすること） */
    async install(label: string, scope = MAIN): Promise<Offline> {
      const next = worker(label, scope);
      await next.store();
      await next.dropOld();
      return next;
    },
    /** 時間を進める。待っているもののうち、ms 以内のものが終わる */
    passTime(ms: number) {
      for (const timer of timers.filter((t) => t.ms <= ms)) timer.done();
    },
  };
}

function navigation(url: string): Request {
  const request = new Request(url);
  // mode: "navigate" の Request は、ブラウザだけが作れる
  Object.defineProperty(request, "mode", { value: "navigate" });
  return request;
}

/** 開いて（読んで）返ってきたもの。手を出さなければ null */
async function get(offline: Offline, request: Request): Promise<string | null> {
  const works: Promise<unknown>[] = [];
  const response = await offline.respond(request, (work) => works.push(work));
  const body = response === null ? null : await response.text();
  await Promise.all(works);
  return body;
}
const openPage = (offline: Offline, url = MAIN) => get(offline, navigation(url));
const load = (offline: Offline, url: string) => get(offline, new Request(url));

describe("一度開いたあとは通信なしで開ける", () => {
  it("一度開いたあとは通信なしでページが開く", async () => {
    const t = setUp();
    t.publish("1");
    const offline = await t.install("1");
    t.server.online = false;
    expect(await openPage(offline)).toBe("ページ 1");
    expect(await load(offline, `${MAIN}assets/index-1.js`)).toBe("プログラム 1");
    expect(await load(offline, `${MAIN}assets/worker-1.js`)).toBe("問題作り 1");
  });

  it("送られてきたリンクも通信なしで開く", async () => {
    const t = setUp();
    t.publish("1");
    const offline = await t.install("1");
    t.server.online = false;
    expect(await openPage(offline, `${MAIN}?openExternalBrowser=1`)).toBe("ページ 1");
    expect(await openPage(offline, `${MAIN}?openExternalBrowser=1#n=8&d=2&b=abc`)).toBe("ページ 1");
    expect(await openPage(offline, `${MAIN}index.html`)).toBe("ページ 1");
  });

  it("返事が遅いときは取っておいた版で開く", async () => {
    const t = setUp();
    t.publish("1");
    const offline = await t.install("1");
    t.server.hold = new Promise(() => {});
    let opened: string | null = null;
    const opening = openPage(offline).then((body) => {
      opened = body;
    });
    t.passTime(PAGE_WAIT_MS - 1);
    await new Promise((r) => setImmediate(r));
    expect(opened).toBe(null);
    t.passTime(PAGE_WAIT_MS);
    await opening;
    expect(opened).toBe("ページ 1");
    expect(PAGE_WAIT_MS).toBe(3000);
  });

  it("サーバーが壊れているときは取っておいた版で開く", async () => {
    const t = setUp();
    t.publish("1");
    const offline = await t.install("1");
    for (const status of [500, 502, 503]) {
      t.server.status = status;
      expect(await openPage(offline)).toBe("ページ 1");
    }
  });

  it("取り置きが使えなくても通信があれば今までどおり開く", async () => {
    const t = setUp();
    t.publish("1");
    const offline = t.worker("1");
    t.shelf.broken = true;
    expect(await openPage(offline)).toBe("ページ 1");
    expect(await load(offline, `${MAIN}assets/index-1.js`)).toBe("プログラム 1");
    t.server.files.set(`${MAIN}assets/rare.woff2`, "珍しい字");
    expect(await load(offline, `${MAIN}assets/rare.woff2`)).toBe("珍しい字");
  });

  it("取り置きが無ければ返事が遅くても最後まで待つ", async () => {
    const t = setUp();
    t.publish("1");
    const offline = t.worker("1");
    let answer = () => {};
    t.server.hold = new Promise((resolve) => {
      answer = resolve;
    });
    const opening = openPage(offline);
    t.passTime(PAGE_WAIT_MS);
    await new Promise((r) => setImmediate(r));
    answer();
    expect(await opening).toBe("ページ 1");
    // 壊れているサーバーの返事も、ほかに出すものが無ければそのまま
    t.server.status = 503;
    expect(await openPage(offline)).toBe("壊れている");
  });
});

describe("新しい版に切り替わる", () => {
  it("通信があれば新しい版がすぐ出る", async () => {
    const t = setUp();
    t.publish("1");
    const offline = await t.install("1");
    expect(await openPage(offline)).toBe("ページ 1");
    t.publish("2");
    // まだ前の版の仕組みが動いている
    expect(await openPage(offline)).toBe("ページ 2");
    expect(await load(offline, `${MAIN}assets/index-2.js`)).toBe("プログラム 2");
  });

  it("新しい版を取り終えたら前の版の取り置きを消す", async () => {
    const t = setUp();
    t.publish("1");
    await t.install("1");
    t.publish("2");
    const offline = await t.install("2");
    t.server.online = false;
    expect(await openPage(offline)).toBe("ページ 2");
    expect([...t.shelf.caches.keys()]).toEqual(["nekopatch-main-v-2"]);
  });

  it("ブラウザに古い控えがあっても、新しい版を取っておける", async () => {
    const t = setUp();
    t.publish("1");
    // 仕組みが入る前に、普通に開いた
    await t.server.fetch(new Request(MAIN));
    t.publish("2");
    const offline = await t.install("2");
    t.server.online = false;
    expect(await openPage(offline)).toBe("ページ 2");
  });

  it("新しい版を取り終えられなければ前の版の取り置きで開く", async () => {
    const t = setUp();
    t.publish("1");
    const before = await t.install("1");
    t.publish("2");
    t.server.files.delete(`${MAIN}assets/worker-2.js`);
    await expect(t.install("2")).rejects.toThrow();
    t.server.online = false;
    expect(await openPage(before)).toBe("ページ 1");
    expect(await load(before, `${MAIN}assets/index-1.js`)).toBe("プログラム 1");
  });

  it("配信の途中で中身が食い違う版は取っておかない", async () => {
    const t = setUp();
    t.publish("1");
    const before = await t.install("1");
    t.publish("2");
    t.server.files.set(MAIN, "ページ 1");
    await expect(t.install("2")).rejects.toThrow();
    expect(t.shelf.caches.get("nekopatch-main-v-2")?.size ?? 0).toBe(0);
    t.server.online = false;
    expect(await openPage(before)).toBe("ページ 1");
  });
});

describe("取り置きがほかのページと混ざらない", () => {
  it("本物の仕組みは確かめ用のページに手を出さない", async () => {
    const t = setUp();
    t.publish("1");
    t.publish("9", PREVIEW);
    const offline = await t.install("1");
    for (const online of [true, false]) {
      t.server.online = online;
      expect(await openPage(offline, PREVIEW)).toBe(null);
      expect(await openPage(offline, `${ORIGIN}/nekopatch/preview`)).toBe(null);
      expect(await load(offline, `${PREVIEW}assets/index-9.js`)).toBe(null);
    }
  });

  it("自分の古い取り置きだけを消す", async () => {
    const t = setUp();
    await t.shelf.open("ballsort-abc");
    t.publish("1");
    t.publish("8", PREVIEW);
    await t.install("1");
    await t.install("8", PREVIEW);
    t.publish("2");
    await t.install("2");
    expect([...t.shelf.caches.keys()].sort()).toEqual([
      "ballsort-abc",
      "nekopatch-main-v-2",
      "nekopatch-preview-v-8",
    ]);
    t.publish("9", PREVIEW);
    await t.install("9", PREVIEW);
    expect([...t.shelf.caches.keys()].sort()).toEqual([
      "ballsort-abc",
      "nekopatch-main-v-2",
      "nekopatch-preview-v-9",
    ]);
  });

  it("確かめ用のページが無くなったらそのまま知らせる", async () => {
    const t = setUp();
    t.publish("9", PREVIEW);
    const offline = await t.install("9", PREVIEW);
    t.server.files.clear();
    expect(await openPage(offline, PREVIEW)).toBe("ありません");
  });

  it("取り置きの仕組みはこのサイトのファイルを取るほかの通信をしない", async () => {
    const t = setUp();
    t.publish("1");
    const offline = await t.install("1");
    const touched = (request: Request) => offline.respond(request, () => {}) !== null;
    expect(touched(new Request("https://example.com/nekopatch/a.js"))).toBe(false);
    expect(touched(new Request(`${ORIGIN}/ballsort/`))).toBe(false);
    expect(touched(new Request(MAIN, { method: "POST", body: "記録" }))).toBe(false);
  });
});

describe("文字の形", () => {
  it("備考に書いた珍しい字の形は一度出したら取っておく", async () => {
    const t = setUp();
    const rare = `${MAIN}assets/zen-maru-gothic-3-500.woff2`;
    t.publish("1");
    t.server.files.set(rare, "珍しい字");
    const first = await t.install("1");
    expect(await load(first, rare)).toBe("珍しい字");
    t.publish("2");
    const second = await t.install("2");
    t.server.online = false;
    expect(await load(second, rare)).toBe("珍しい字");
  });

  it("取れなかった字の形や、字の形でないファイルは、取っておかない", async () => {
    const t = setUp();
    t.publish("1");
    const offline = await t.install("1");
    t.server.files.set(`${MAIN}licenses/a.txt`, "使用条件");
    expect(await load(offline, `${MAIN}assets/none.woff2`)).toBe("ありません");
    expect(await load(offline, `${MAIN}licenses/a.txt`)).toBe("使用条件");
    expect(t.shelf.caches.get("nekopatch-main-fonts")?.size ?? 0).toBe(0);
  });
});
