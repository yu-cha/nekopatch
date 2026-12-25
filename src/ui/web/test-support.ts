// 画面のテストの道具。localStorage の代わりと、決まった並びの乱数。
import type { ChangeLogStore, Random, StoredChange } from "../../core/index.ts";
import type { KeyValue } from "./save-store.ts";

/** localStorage の代わり。中身を見たり、書き込みを失敗させたりできる */
export class MemoryStorage implements KeyValue {
  readonly items = new Map<string, string>();
  failWrites = false;
  /** このキーへの書き込みだけを失敗させる（大きい値だけが入らないとき） */
  failKey: string | null = null;
  constructor(initial: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(initial)) this.items.set(k, v);
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.failWrites || key === this.failKey) throw new Error("QuotaExceededError");
    this.items.set(key, value);
  }
  keysStartingWith(prefix: string): string[] {
    return [...this.items.keys()].filter((k) => k.startsWith(prefix));
  }
}

/** 控えの置き場所の代わり。急に終わっても残る。使えない状態にもできる */
export class MemoryChangeLog implements ChangeLogStore {
  items: StoredChange[] = [];
  available = true;
  private order = 0;
  async readAll(): Promise<readonly StoredChange[] | null> {
    return this.available ? structuredClone(this.items) : null;
  }
  async update(remove: readonly number[], add: readonly unknown[]): Promise<void> {
    if (!this.available) throw new Error("控えが使えません");
    this.items = this.items.filter((c) => !remove.includes(c.order));
    for (const value of add)
      this.items.push({ order: ++this.order, value: structuredClone(value) });
  }
  async restart(value: unknown): Promise<void> {
    await this.update(
      this.items.map((c) => c.order),
      [value],
    );
  }
}

/** 種から決まる乱数（mulberry32。src/core/test-support.ts と同じ。UI はロジックの入口しか使えないので写した） */
export function seededRandom(seed: number): Random {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
