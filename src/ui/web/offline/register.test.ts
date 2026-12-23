import { describe, expect, it } from "vitest";
import { registerOffline } from "./register.ts";

/** 登録の相手だけを持つ、ブラウザの代わり */
function fakeWindow(serviceWorker: unknown, readyState = "interactive") {
  const target = new EventTarget();
  return Object.assign(target, {
    navigator: { serviceWorker },
    document: { readyState },
  }) as unknown as Window;
}

describe("取り置きの仕組みの登録", () => {
  it("ページの読み込みが終わってから、同じ場所の sw.js を 1 回登録する", () => {
    const registered: string[] = [];
    const win = fakeWindow({
      register: async (url: string) => {
        registered.push(url);
      },
    });
    registerOffline(win);
    expect(registered).toEqual([]);
    win.dispatchEvent(new Event("load"));
    win.dispatchEvent(new Event("load"));
    expect(registered).toEqual(["./sw.js"]);
  });

  it("使えないブラウザでも、登録に失敗しても、例外を外に出さない", async () => {
    registerOffline(fakeWindow(undefined, "complete"));
    registerOffline(
      fakeWindow({ register: () => Promise.reject(new Error("使えない")) }, "complete"),
    );
    // 受け止めていない失敗があれば、ここで Vitest が落とす
    await new Promise((r) => setTimeout(r, 0));
  });
});
