import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  indexedDbChangeLog,
  MAIN_CHANGES,
  READ_WAIT_MS,
  TRIAL_CHANGES,
} from "./change-log-store.ts";
import { MAIN_KEYS, TRIAL_KEYS, TRIAL_PREFIX } from "./save-store.ts";

// 本物の IndexedDB の読み書きは、scripts/crash-check.ts が本物のブラウザで確かめる

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("控えの置き場所（IndexedDB）", () => {
  it("控えがいつまでも読めなければ、待つのをやめて始める", async () => {
    // open を頼んでも、知らせが来ない
    const silent = { open: () => ({}) } as unknown as IDBFactory;
    let result: unknown = "まだ";
    void indexedDbChangeLog(silent, MAIN_CHANGES)
      .readAll()
      .then((r) => {
        result = r;
      });
    expect(READ_WAIT_MS).toBe(3000);
    await vi.advanceTimersByTimeAsync(2999);
    expect(result).toBe("まだ");
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBeNull();
  });

  it("IndexedDB が無ければ、読むのはすぐ null、書くのは失敗になる", async () => {
    const log = indexedDbChangeLog(undefined, MAIN_CHANGES);
    expect(await log.readAll()).toBeNull();
    await expect(log.update([], ["x"])).rejects.toThrow();
    await expect(log.restart("x")).rejects.toThrow();
  });

  it("開くと例外になっても、読むのは null になる", async () => {
    const throwing = {
      open: () => {
        throw new Error("SecurityError");
      },
    } as unknown as IDBFactory;
    expect(await indexedDbChangeLog(throwing, MAIN_CHANGES).readAll()).toBeNull();
  });

  it("確かめ用のページの控えは、本物と別の場所に置く", () => {
    expect(TRIAL_CHANGES).not.toBe(MAIN_CHANGES);
    expect(TRIAL_KEYS.ledger).not.toBe(MAIN_KEYS.ledger);
    for (const name of [TRIAL_CHANGES, TRIAL_KEYS.ledger])
      expect(name.startsWith(TRIAL_PREFIX)).toBe(true);
    for (const name of [MAIN_CHANGES, MAIN_KEYS.ledger])
      expect(name.startsWith(TRIAL_PREFIX)).toBe(false);
  });
});
