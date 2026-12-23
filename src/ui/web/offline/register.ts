// ページの側から、取り置きの仕組み（sw.js）を登録する。
// 確かめ用のページでは、その場所（preview/）の sw.js が登録され、受け持つのもその場所だけになる。

/** ページの読み込みが終わってから登録する。使えない・失敗したときも、ゲームは今までどおり動く */
export function registerOffline(win: Window): void {
  const container = win.navigator.serviceWorker as ServiceWorkerContainer | undefined;
  // http のページ（VM での確認など）では使えない
  if (container === undefined) return;
  const register = () => {
    container.register("./sw.js").catch(() => {
      // 次に開いたときに、もう一度登録する
    });
  };
  if (win.document.readyState === "complete") register();
  else win.addEventListener("load", register, { once: true });
}
