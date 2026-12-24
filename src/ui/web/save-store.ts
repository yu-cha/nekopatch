// ブラウザの保存領域（localStorage）への読み書き。
// 保存のキーと形は、作り直す前（2026-10-21 まで）と同じ。ナンの今までの記録をそのまま読む。
// 確かめ用のページ（/nekopatch/preview/）は、同じ yu-cha.github.io の保存領域を本物と共有するので、
// 別のキーを使い、本物のキーには書かない（decisions の 2026-10-22 の判断を参照）。
// 遊んだ盤面の形は、記録とは別のキーに置く。盤面を知らない前の版が記録を保存し直しても、消えないようにするため（判断 490d）。
// 備考と「自動×」の印も、同じ理由で別のキーに置く（判断 c995）。もらった盤面の印も同じ（判断 73b0）。
// 控えの帳面（どの変化まで記録に入れ終えたか。判断 9fba）は、記録と一緒に巻き戻るよう、同じ localStorage に置く。

import {
  type Boards,
  type ClearRecord,
  type GameState,
  type Ledger,
  type Notes,
  parseLedger,
  parseSavedGame,
  parseStoredBoards,
  parseStoredHistory,
  parseStoredNotes,
  parseStoredReceived,
  type Received,
  type ReceivedBoards,
  type RecordNote,
  type RecordsData,
  type SavedData,
  type SavedGame,
  serializeBoards,
  serializeGame,
  serializeHistory,
  serializeLedger,
  serializeNotes,
  serializeReceived,
} from "../../core/index.ts";

/** localStorage のうち、使う部分 */
export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface StorageKeys {
  /** 遊びかけの盤面と設定、「クリア ○ 問」の数 */
  readonly game: string;
  /** クリアの記録 */
  readonly history: string;
  /** 遊んだ盤面の形（記録の鍵 → 盤面の符号） */
  readonly boards: string;
  /** 備考と印（記録の鍵 → 文、「難」、「自動×」） */
  readonly notes: string;
  /** もらった盤面の印（記録の鍵 → 送った人のタイムとヒントの回数） */
  readonly received: string;
  /** 記録の変化の控えの帳面 */
  readonly ledger: string;
}

/** 本物のキー（game と history は作り直す前と同じ） */
export const MAIN_KEYS: StorageKeys = {
  game: "nekopatch-v1",
  history: "nekopatch-history-v1",
  boards: "nekopatch-boards-v1",
  notes: "nekopatch-notes-v1",
  received: "nekopatch-received-v1",
  ledger: "nekopatch-ledger-v1",
};

/** 確かめ用のページのキー。すべてこの前置きで始める */
export const TRIAL_PREFIX = "nekopatch-preview-";
export const TRIAL_KEYS: StorageKeys = {
  game: `${TRIAL_PREFIX}v1`,
  history: `${TRIAL_PREFIX}history-v1`,
  boards: `${TRIAL_PREFIX}boards-v1`,
  notes: `${TRIAL_PREFIX}notes-v1`,
  received: `${TRIAL_PREFIX}received-v1`,
  ledger: `${TRIAL_PREFIX}ledger-v1`,
};

/**
 * 確かめ用の保存領域。prefix で始まらないキーへの書き込みを止める（本物の記録を書き換えないため）。
 * 確かめ用のキーがまだ無ければ、本物の記録を写す（本物は読むだけ）
 */
export function trialStorage(storage: KeyValue, prefix: string = TRIAL_PREFIX): KeyValue {
  const guarded: KeyValue = {
    getItem: (key) => storage.getItem(key),
    setItem(key, value) {
      if (!key.startsWith(prefix))
        throw new Error(`確かめ用のページは、${prefix} で始まらないキーに書きません: ${key}`);
      storage.setItem(key, value);
    },
  };
  // 帳面は写さない（本物の控えは読まないので、本物の印は要らない）
  for (const name of ["game", "history", "boards", "notes", "received"] as const) {
    if (guarded.getItem(TRIAL_KEYS[name]) !== null) continue;
    const real = guarded.getItem(MAIN_KEYS[name]);
    if (real !== null) {
      try {
        guarded.setItem(TRIAL_KEYS[name], real);
      } catch {
        // 写せなくても、確かめ用のページは空の記録で動く
      }
    }
  }
  return guarded;
}

/** 記録と状態の保存。保存に失敗したら false を返す（例外は投げない） */
export class SaveStore implements SavedData {
  /** 読めない値を残せなかったキー。上書きすると元の値が失われるので、書かない */
  private readonly locked = new Set<string>();
  /** 読めない値があって、別のキーに残したか */
  unreadableFound = false;

  private readonly kv: KeyValue;
  private readonly keys: StorageKeys;
  private readonly now: () => number;

  constructor(kv: KeyValue, keys: StorageKeys, now: () => number) {
    this.kv = kv;
    this.keys = keys;
    this.now = now;
  }

  loadRecords(): ClearRecord[] {
    const raw = this.read(this.keys.history);
    const { records, intact } = parseStoredHistory(raw);
    if (!intact && raw !== null && this.keepUnreadable(this.keys.history, raw)) {
      // 読めた記録だけで書き直す。次からは、読めない部分を毎回残し直さない
      this.saveRecords(records);
    }
    return records;
  }

  saveRecords(records: readonly ClearRecord[]): boolean {
    return this.write(this.keys.history, serializeHistory(records));
  }

  loadBoards(): Map<string, string> {
    const raw = this.read(this.keys.boards);
    const { boards, intact } = parseStoredBoards(raw);
    if (!intact && raw !== null && this.keepUnreadable(this.keys.boards, raw)) {
      // 読めた盤面の形だけで書き直す。次からは、読めない部分を毎回残し直さない
      this.saveBoards(boards);
    }
    return boards;
  }

  saveBoards(boards: Boards): boolean {
    return this.write(this.keys.boards, serializeBoards(boards));
  }

  loadNotes(): Map<string, RecordNote> {
    const raw = this.read(this.keys.notes);
    const { notes, intact } = parseStoredNotes(raw);
    if (!intact && raw !== null && this.keepUnreadable(this.keys.notes, raw)) {
      // 読めた備考と印だけで書き直す。次からは、読めない部分を毎回残し直さない
      this.saveNotes(notes);
    }
    return notes;
  }

  saveNotes(notes: Notes): boolean {
    return this.write(this.keys.notes, serializeNotes(notes));
  }

  loadReceived(): Map<string, Received> {
    const raw = this.read(this.keys.received);
    const { received, intact } = parseStoredReceived(raw);
    if (!intact && raw !== null && this.keepUnreadable(this.keys.received, raw)) {
      // 読めた印だけで書き直す。次からは、読めない部分を毎回残し直さない
      this.saveReceived(received);
    }
    return received;
  }

  saveReceived(received: ReceivedBoards): boolean {
    return this.write(this.keys.received, serializeReceived(received));
  }

  loadGame(): SavedGame | null {
    const raw = this.read(this.keys.game);
    const { game, intact } = parseSavedGame(raw);
    if (!intact && raw !== null) this.keepUnreadable(this.keys.game, raw);
    return game;
  }

  /** 保存してある「クリア ○ 問」の数。読めなければ 0。読めない値を残し直したりはしない */
  storedSolvedCount(): number {
    return parseSavedGame(this.read(this.keys.game)).game?.solvedCount ?? 0;
  }

  saveGame(state: GameState): boolean {
    return this.write(this.keys.game, serializeGame(state));
  }

  loadAll(): { data: RecordsData; game: SavedGame | null } {
    const game = this.loadGame();
    return {
      data: {
        solvedCount: game?.solvedCount ?? 0,
        records: this.loadRecords(),
        boards: this.loadBoards(),
        notes: this.loadNotes(),
        received: this.loadReceived(),
      },
      game,
    };
  }

  /** 記録を最後に書く。途中で失敗しても、盤面の形や備考が余るだけで害は無い */
  saveAll(data: RecordsData, game: GameState | null): boolean {
    return (
      this.saveBoards(data.boards) &&
      this.saveNotes(data.notes ?? new Map()) &&
      this.saveReceived(data.received ?? new Map()) &&
      this.saveRecords(data.records) &&
      (game === null || this.saveGame(game))
    );
  }

  loadLedger(): Ledger {
    return parseLedger(this.read(this.keys.ledger));
  }

  saveLedger(ledger: Ledger): boolean {
    return this.write(this.keys.ledger, serializeLedger(ledger));
  }

  private read(key: string): string | null {
    try {
      return this.kv.getItem(key);
    } catch {
      return null;
    }
  }

  private write(key: string, value: string): boolean {
    if (this.locked.has(key)) return false;
    try {
      this.kv.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }

  /** 読めない値を、消さずに別のキー（<キー>-unreadable-<日時>）に残す */
  private keepUnreadable(key: string, raw: string): boolean {
    this.unreadableFound = true;
    if (this.write(`${key}-unreadable-${this.now()}`, raw)) {
      // 前に残せなかったキーでも、残せたら書き直してよい
      this.locked.delete(key);
      return true;
    }
    this.locked.add(key);
    return false;
  }
}
