// 一度開いたあとは通信なしで開けるようにする手順（変更提案 add-offline、判断 fa92）。
// Service Worker（sw.ts）の中で動く。取り置きの場所、サーバー、待つことは、窓口（OfflinePorts）で受ける。
//
// - ページは、先にサーバーに聞く。取り置きを出すのは、通信できない・サーバーが壊れている・返事が遅いときだけ
//   （新しい版を配信したら、通信があればすぐ出る。古い版のまま止まらない）。
// - 取り置きは版ごとに作り、全部そろったときだけ入れ替える。
// - 取り置きが使えないときも、通信があれば今までどおり開けるようにする（取り置きの失敗を外に出さない）。

/** ページの返事をこれだけ待って来なければ、取り置きを出す */
export const PAGE_WAIT_MS = 3000;

/** ビルドが作って sw.js に埋め込む値（scripts/offline-build.ts） */
export interface OfflineBuild {
  /** 取り置きの名前の前置き。同じ住所のほかのページの取り置きと混ざらないようにする */
  readonly prefix: string;
  /** 取っておくファイルの中身から作る、版の名前 */
  readonly version: string;
  /** 取っておくファイル。path は sw.js のある場所から。integrity は中身のハッシュ（合わなければ取り置きは失敗する） */
  readonly files: readonly { readonly path: string; readonly integrity: string }[];
  /** 手を出さない場所（sw.js のある場所から。確かめ用のページの "preview/"） */
  readonly leaveAlone: readonly string[];
}

export interface OfflinePorts {
  readonly caches: Pick<CacheStorage, "open" | "keys" | "delete">;
  fetch(request: Request): Promise<Response>;
  wait(ms: number): Promise<void>;
}

/** 手順が見る、読み込みの頼み（Request）の中身 */
export type PageRequest = Pick<Request, "url" | "method" | "mode">;

export interface Offline {
  /** この版のファイルを全部取っておく。1 つでも取れない・中身が違うときは失敗し、何も残さない */
  store(): Promise<void>;
  /** 自分の古い版の取り置きを消す */
  dropOld(): Promise<void>;
  /** 返すもの。null なら手を出さず、ブラウザの普通の読み込みに任せる。keepAlive には、返事のあとに続ける仕事を渡す */
  respond(request: Request, keepAlive: (work: Promise<unknown>) => void): Promise<Response> | null;
}

/** scope は、この仕組みが受け持つ場所（sw.js のある場所。例: https://yu-cha.github.io/nekopatch/） */
export function createOffline(build: OfflineBuild, scope: string, ports: OfflinePorts): Offline {
  const versions = `${build.prefix}v-`;
  const current = `${versions}${build.version}`;
  // 一度出した珍しい字の形。版が変わっても残す（ファイル名に中身のハッシュが付くので、古くならない）
  const fonts = `${build.prefix}fonts`;

  function inCharge(url: URL): boolean {
    return (
      url.href.startsWith(scope) &&
      !build.leaveAlone.some((path) => url.href.startsWith(new URL(path, scope).href))
    );
  }

  async function kept(cacheName: string, url: string): Promise<Response | undefined> {
    try {
      const cache = await ports.caches.open(cacheName);
      return await cache.match(url, { ignoreVary: true });
    } catch {
      return undefined;
    }
  }

  async function keepFont(url: string, response: Response): Promise<void> {
    try {
      const cache = await ports.caches.open(fonts);
      await cache.put(url, response);
    } catch {
      // 取っておけなくても、今の画面には出ている
    }
  }

  async function page(request: PageRequest): Promise<Response> {
    // ブラウザの控え（10 分）を使わず、毎回サーバーに確かめる
    const answer = ports
      .fetch(new Request(request.url, { cache: "no-cache", redirect: "manual" }))
      .catch(() => null);
    const first = await Promise.race([answer, ports.wait(PAGE_WAIT_MS).then(() => null)]);
    if (first !== null && first.status < 500) return first;
    // アドレスの ? の後ろが違っても、同じページを出す
    return (await kept(current, scope)) ?? (await answer) ?? Response.error();
  }

  async function file(
    request: Request,
    keepAlive: (work: Promise<unknown>) => void,
  ): Promise<Response> {
    const found = (await kept(current, request.url)) ?? (await kept(fonts, request.url));
    if (found !== undefined) return found;
    const response = await ports.fetch(request);
    if (new URL(request.url).pathname.endsWith(".woff2") && response.status === 200)
      keepAlive(keepFont(request.url, response.clone()));
    return response;
  }

  return {
    async store() {
      const cache = await ports.caches.open(current);
      await cache.addAll(
        build.files.map(
          ({ path, integrity }) =>
            new Request(new URL(path, scope), { cache: "no-cache", integrity }),
        ),
      );
    },
    async dropOld() {
      const names = await ports.caches.keys();
      const old = names.filter((name) => name.startsWith(versions) && name !== current);
      await Promise.all(old.map((name) => ports.caches.delete(name)));
    },
    respond(request, keepAlive) {
      const url = new URL(request.url);
      if (request.method !== "GET" || !inCharge(url)) return null;
      if (request.mode !== "navigate") return file(request, keepAlive);
      const path = url.origin + url.pathname;
      return path === scope || path === `${scope}index.html` ? page(request) : null;
    },
  };
}
