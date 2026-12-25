// 記録の変化の控えの置き場所（判断 9fba）。IndexedDB は、書くとすぐスマホに書かれ、書き終わりも分かる。
// 使えない・失敗したときは、読むのは null、書くのは失敗（reject）になる。呼ぶ側（src/core/change-log.ts）が受け止める。

import type { ChangeLogStore, StoredChange } from "../../core/index.ts";

/** 控えの置き場所の名前。確かめ用のページは、本物と分ける */
export const MAIN_CHANGES = "nekopatch-changes";
export const TRIAL_CHANGES = "nekopatch-preview-changes";

/** 開いたときに、控えを読み終わるのを、読み直しも合わせて何ミリ秒まで待つか。過ぎたら、控えを使わずにゲームを始める */
export const READ_WAIT_MS = 6000;

const STORE = "changes";

function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const q = factory.open(name, 1);
    q.onupgradeneeded = () => {
      // 番号（鍵）はブラウザが付ける。全部捨てても、番号は使い回されない
      q.result.createObjectStore(STORE, { autoIncrement: true });
    };
    q.onsuccess = () => resolve(q.result);
    q.onerror = () => reject(q.error);
  });
}

/** factory は、使えなければ undefined */
export function indexedDbChangeLog(factory: IDBFactory | undefined, name: string): ChangeLogStore {
  let opened: Promise<IDBDatabase> | null = null;
  function database(): Promise<IDBDatabase> {
    if (factory === undefined) return Promise.reject(new Error("IndexedDB が使えません"));
    if (opened !== null) return opened;
    const forget = () => {
      opened = null;
    };
    const p = openDatabase(factory, name).then((db) => {
      // ブラウザが閉じたら（保存領域を消したなど）、次に使うときに開き直す
      db.onclose = forget;
      db.onversionchange = () => {
        db.close();
        forget();
      };
      return db;
    });
    p.catch(forget);
    opened = p;
    return p;
  }

  /** 1 回の書き込み。全部書けたときだけ済む。strict は、スマホに書き終わるまで済んだことにしない */
  async function write(run: (store: IDBObjectStore) => void): Promise<void> {
    const db = await database();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite", { durability: "strict" });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      run(tx.objectStore(STORE));
    });
  }

  async function read(): Promise<StoredChange[]> {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const store = tx.objectStore(STORE);
      const keys = store.getAllKeys();
      const values = store.getAll();
      tx.oncomplete = () =>
        resolve(values.result.map((value, i) => ({ order: Number(keys.result[i]), value })));
      tx.onabort = () => reject(tx.error);
    });
  }

  let deadline: number | null = null;
  return {
    readAll() {
      deadline ??= Date.now() + READ_WAIT_MS;
      const wait = Math.max(0, deadline - Date.now());
      return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), wait);
        read()
          .catch(() => null)
          .then((all) => {
            clearTimeout(timer);
            resolve(all);
          });
      });
    },
    update: (remove, add) =>
      write((store) => {
        for (const order of remove) store.delete(order);
        for (const value of add) store.add(value);
      }),
    restart: (value) =>
      write((store) => {
        store.clear();
        store.add(value);
      }),
  };
}
