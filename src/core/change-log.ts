// 記録の変化の控え（判断 9fba）。
// ブラウザは localStorage への書き込みをためてから書くので、急に終わると、最後の変化が無かったことになる（巻き戻る）。
// 記録が変わるたびに、その変化を 1 つ、すぐ書かれる別の置き場所（控え）にも書く。localStorage に入れ終えた控えには、
// localStorage の中に印を付ける。巻き戻ると印も一緒に巻き戻るので、開いたときに印の無い控えから後ろをやり直せば戻る。
// やり直しは、どれも 2 回しても結果が変わらない形にする。
// 控えを書き終わるまで（書けなければ、書けるまで）は、変化を localStorage の側にも残す。書けなかった変化を忘れると、
// 次に開いたときに、それより古い控えのやり直しが打ち消してしまう（消した記録が戻る、読み込んだ記録が消える）ため。

import { encodeBoard } from "./board.ts";
import { isRecordKey, type RecordNote, readNoteFields } from "./notes.ts";
import {
  type ClearRecord,
  compareWin,
  exportText,
  importRecords,
  parseExport,
  type RecordsData,
  recordKey,
} from "./records.ts";
import type { GameState, SavedGame } from "./saved-game.ts";

/** 記録の変化 */
export type RecordChange =
  /** 1 回のクリア。text は、その 1 件だけの書き出しファイルの形（clearChange で作る） */
  | { readonly kind: "clear"; readonly text: string }
  /** 記録 1 件の備考と印を、note にした（null は、どれも無い） */
  | { readonly kind: "note"; readonly key: string; readonly note: RecordNote | null }
  /**
   * upTo までの日時の記録を、全部消した（eraseChange で作る）。solvedCount は、消したときの「クリア ○ 問」
   * （全部消しても数は残る。消す前のクリアの控えは捨てるので、ここで数だけを引き継ぐ）
   */
  | { readonly kind: "erase"; readonly upTo: number; readonly solvedCount: number }
  /** 書き出したファイルを読み込んだ。text はファイルの中身 */
  | { readonly kind: "import"; readonly text: string };

/** rec をクリアした、という変化。all は、rec を足したあとの記録の全部 */
export function clearChange(rec: ClearRecord, all: RecordsData): RecordChange {
  return { kind: "clear", text: exportText({ ...all, records: [rec] }, new Date(rec.at)) };
}

/** all の記録を全部消した、という変化。時計が戻っていても、消した記録は全部含める */
export function eraseChange(all: RecordsData, now: number): RecordChange {
  let upTo = now;
  for (const r of all.records) if (r.at > upTo) upTo = r.at;
  return { kind: "erase", upTo, solvedCount: all.solvedCount };
}

/** 控えの置き場所に入っている 1 つ。order は、置き場所が付けた番号 */
export interface StoredChange {
  readonly order: number;
  readonly value: unknown;
}

/** 控えの置き場所（窓口）。書く操作は、書き終わったら済み、書けなければ失敗（reject）になる。途中までは書かない */
export interface ChangeLogStore {
  /** 全部読む。使えないか、時間内に読めなければ null */
  readAll(): Promise<readonly StoredChange[] | null>;
  /** remove の番号のものを捨て、add を足す */
  update(remove: readonly number[], add: readonly unknown[]): Promise<void>;
  /** 前のものを全部捨てて、value だけにする */
  restart(value: unknown): Promise<void>;
}

/** 控えの帳面。記録と同じ localStorage に置き、一緒に巻き戻るようにする */
export interface Ledger {
  /** 入れ終えた印。記録に入れ終えた控えの id → 印を付けた日時 */
  readonly applied: ReadonlyMap<string, number>;
  /** 控えの置き場所に、まだ書き終わっていない変化。古い順 */
  readonly unsent: readonly unknown[];
  /** 一番新しい変化の日時（LoggedChange の at） */
  readonly last: number;
}

/** 保存してある記録と遊びかけの状態（窓口） */
export interface SavedData {
  loadAll(): { readonly data: RecordsData; readonly game: SavedGame | null };
  /** 全部書けたら true。game が null なら、遊びかけの状態は書かない */
  saveAll(data: RecordsData, game: GameState | null): boolean;
  loadLedger(): Ledger;
  saveLedger(ledger: Ledger): boolean;
}

/**
 * 控えを、記録に入れ終えた印を付けてから何ミリ秒残すか。付けたばかりの印は、まだスマホに書かれていないことがある。
 * ブラウザが localStorage を書くのは遅くとも 1 時間ほどなので、十分長い
 */
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** 書き終わっていない変化を、帳面に残す量（文字数）。控えがずっと使えないときに、増え続けないようにする */
export const UNSENT_MAX = 500_000;

/** 保存してある帳面を読む。読めなければ、空とみなす（控えを全部やり直すだけで、記録は増えも減りもしない） */
export function parseLedger(raw: string | null): Ledger {
  const applied = new Map<string, number>();
  let parsed: unknown = null;
  try {
    parsed = raw === null ? null : JSON.parse(raw);
  } catch {
    // 空とみなす
  }
  if (typeof parsed !== "object" || parsed === null) return { applied, unsent: [], last: 0 };
  const { applied: marks, unsent, last } = parsed as Record<string, unknown>;
  if (typeof marks === "object" && marks !== null)
    for (const [id, at] of Object.entries(marks)) if (typeof at === "number") applied.set(id, at);
  return {
    applied,
    unsent: Array.isArray(unsent) ? unsent : [],
    last: typeof last === "number" ? last : 0,
  };
}

export function serializeLedger(ledger: Ledger): string {
  return JSON.stringify({ ...ledger, applied: Object.fromEntries(ledger.applied) });
}

/** 控えの 1 つを読んだもの */
interface LoggedChange {
  readonly id: string;
  /** 控えを作った日時。時計が戻っても、あとの変化ほど大きくする（Ledger の last） */
  readonly at: number;
  readonly step: Step;
}
type Step =
  | { readonly kind: "clear" | "import"; readonly file: RecordsData }
  | Extract<RecordChange, { kind: "note" | "erase" }>;

function readStep(v: Readonly<Record<string, unknown>>): Step | null {
  switch (v.kind) {
    case "clear":
    case "import": {
      const file = typeof v.text === "string" ? parseExport(v.text) : null;
      return file === null ? null : { kind: v.kind, file };
    }
    case "note": {
      if (typeof v.key !== "string" || !isRecordKey(v.key)) return null;
      if (v.note === null) return { kind: "note", key: v.key, note: null };
      if (typeof v.note !== "object" || v.note === undefined) return null;
      const { note, ok } = readNoteFields(v.note as Record<string, unknown>);
      return ok ? { kind: "note", key: v.key, note } : null;
    }
    case "erase":
      return typeof v.upTo === "number" && typeof v.solvedCount === "number"
        ? { kind: "erase", upTo: v.upTo, solvedCount: v.solvedCount }
        : null;
    default:
      return null;
  }
}

function idOf(value: unknown): unknown {
  return typeof value === "object" && value !== null ? (value as { id?: unknown }).id : undefined;
}

/** 書き終わっていない変化が UNSENT_MAX を超えたら、古い方から捨てる。一番新しい 1 つは、大きくても残す */
function limit(unsent: readonly unknown[]): readonly unknown[] {
  const sizes = unsent.map((v) => JSON.stringify(v).length);
  let total = sizes.reduce((a, b) => a + b, 0);
  let drop = 0;
  while (total > UNSENT_MAX && drop < sizes.length - 1) total -= sizes[drop++] ?? 0;
  return unsent.slice(drop);
}

/** 読めない控えと、知らない種類の控え（あとの版が書いたもの）は null。やり直しにも片付けにも数えない */
function readChange(value: unknown): LoggedChange | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || typeof v.at !== "number") return null;
  const step = readStep(v);
  return step === null ? null : { id: v.id, at: v.at, step };
}

function keep<T>(map: ReadonlyMap<string, T> | undefined, keys: ReadonlySet<string>) {
  return new Map([...(map ?? [])].filter(([k]) => keys.has(k)));
}

/** 変化を 1 つやり直す。もう入っている変化なら、何も変わらない */
function redo(data: RecordsData, step: Step): RecordsData {
  switch (step.kind) {
    case "import":
      return importRecords(data, step.file).data;
    case "clear": {
      const { data: next, added } = importRecords(data, step.file);
      const [rec] = step.file.records;
      const code = rec === undefined ? undefined : step.file.boards.get(recordKey(rec));
      // 「クリア ○ 問」は、初めて解いた盤面の数。同じ盤面の記録がもうあれば増やさない
      const isNew =
        rec !== undefined &&
        added > 0 &&
        compareWin(data.records, rec, data.boards, code ?? null).kind === "first";
      return {
        ...next,
        solvedCount: Math.max(data.solvedCount + (isNew ? 1 : 0), step.file.solvedCount),
      };
    }
    case "note": {
      if (!data.records.some((r) => recordKey(r) === step.key)) return data;
      const notes = new Map(data.notes);
      if (step.note === null) notes.delete(step.key);
      else notes.set(step.key, step.note);
      return { ...data, notes };
    }
    case "erase": {
      const records = data.records.filter((r) => r.at > step.upTo);
      const keys = new Set(records.map(recordKey));
      return {
        solvedCount: Math.max(data.solvedCount, step.solvedCount),
        records,
        boards: keep(data.boards, keys),
        notes: keep(data.notes, keys),
        received: keep(data.received, keys),
      };
    }
  }
}

/** index.html の、盤面の大きさと難しさのはじめの選択 */
const FIRST_CHOICE = { n: 8, d: 2 } as const;

/** やり直したクリア。isNew は、まだ記録に入っていなかったか */
interface RedoneClear {
  readonly file: RecordsData;
  readonly isNew: boolean;
}

/**
 * 記録を戻したあとの、遊びかけの状態。変える所が無ければ null。
 * 途中のまま残っている盤面の、最後のクリアが、まだ記録に入っていなかったものなら、クリア済みとして外す
 * （記録に入っているクリアなら、そのあとでもう一度遊んでいる途中）
 */
function restoredGame(
  game: SavedGame | null,
  clears: readonly RedoneClear[],
  solvedCount: number,
): GameState | null {
  const playing = game?.playing ?? null;
  const isPlaying = ({ file }: RedoneClear): boolean => {
    const [rec] = file.records;
    if (playing === null || rec === undefined) return false;
    const { N, reg, diff } = playing.puzzle;
    return rec.n === N && rec.d === diff && file.boards.get(recordKey(rec)) === encodeBoard(N, reg);
  };
  const done = clears.findLast(isPlaying)?.isNew === true;
  if (!done && (game?.solvedCount ?? 0) === solvedCount) return null;
  const left = done ? null : playing;
  // 遊びかけが無ければ、最後にクリアした盤面と同じ大きさ・難しさの、新しい問題で始まる
  const latest = clears.at(-1);
  const last = left === null && latest?.isNew === true ? latest.file.records[0] : undefined;
  return {
    puzzle: left?.puzzle ?? null,
    st: left?.st ?? [],
    elapsed: left?.elapsed ?? 0,
    won: false,
    solvedCount,
    hints: left?.hints ?? 0,
    autoX: game?.autoX ?? false,
    autoXUsed: left?.autoXUsed ?? false,
    received: left?.received ?? null,
    size: last?.n ?? game?.size ?? FIRST_CHOICE.n,
    diff: last?.d ?? game?.diff ?? FIRST_CHOICE.d,
  };
}

/** 開いたときに戻した結果 */
export interface Restored {
  /** 控えを読めたか */
  readonly available: boolean;
  /** 戻した記録の件数 */
  readonly count: number;
  /** 控えの片付けが終わるのを待つ（失敗しても成功になる）。ゲームは待たずに始めてよい */
  readonly tidied: Promise<void>;
}

/** 置き場所の控えと、帳面に残っている変化を合わせて、起きた順に並べたもの */
interface Timeline {
  readonly changes: readonly LoggedChange[];
  /** 控えの id → 置き場所の番号（同じ控えが 2 つ入っていることがある） */
  readonly orders: ReadonlyMap<string, readonly number[]>;
  /** 帳面にだけある変化 */
  readonly onlyInLedger: readonly unknown[];
  /** 読めない控えの id。印を外さない（あとの版が書いた控えの印を消すと、その版に戻ったときにやり直しになる） */
  readonly unreadable: ReadonlySet<unknown>;
}

function timeline(stored: readonly StoredChange[], ledger: Ledger): Timeline {
  const byId = new Map<string, LoggedChange>();
  const orders = new Map<string, number[]>();
  const onlyInLedger: unknown[] = [];
  const unreadable = new Set<unknown>();
  for (const { order, value } of stored) {
    const c = readChange(value);
    if (c === null) {
      unreadable.add(idOf(value));
      continue;
    }
    byId.set(c.id, c);
    orders.set(c.id, [...(orders.get(c.id) ?? []), order]);
  }
  for (const value of ledger.unsent) {
    const c = readChange(value);
    if (c === null || byId.has(c.id)) continue;
    byId.set(c.id, c);
    onlyInLedger.push(value);
  }
  return {
    changes: [...byId.values()].sort((a, b) => a.at - b.at),
    orders,
    onlyInLedger,
    unreadable,
  };
}

/**
 * 開いたとき、ゲームを始める前に呼ぶ。まだ記録に入っていない変化をやり直し、控えを片付ける。
 * 何が起きても失敗（reject）しない（ゲームを始められなくなるため）
 */
export async function restoreChanges(
  log: ChangeLogStore,
  saved: SavedData,
  now: number,
): Promise<Restored> {
  try {
    return await restore(log, saved, now);
  } catch {
    return { available: false, count: 0, tidied: Promise.resolve() };
  }
}

async function restore(log: ChangeLogStore, saved: SavedData, now: number): Promise<Restored> {
  let stored = await log.readAll();
  if (stored === null) return { available: false, count: 0, tidied: Promise.resolve() };
  let ledger = saved.loadLedger();
  let line = timeline(stored, ledger);
  const isNew = (c: LoggedChange) => !ledger.applied.has(c.id);
  if (line.changes.some(isNew)) {
    const known = new Set(line.changes.map((c) => c.id));
    if ([...ledger.applied.keys()].some((id) => !known.has(id))) {
      // 読んだあとで、ほかのタブが控えを足したかもしれない。知らないままやり直すと、その変化を打ち消すので読み直す
      stored = (await log.readAll()) ?? stored;
      ledger = saved.loadLedger();
      line = timeline(stored, ledger);
    }
  }
  const { changes } = line;
  const from = changes.findIndex(isNew);
  let count = 0;
  if (from >= 0) {
    const { data, game } = saved.loadAll();
    const before = new Set(data.records.map(recordKey));
    const clears: RedoneClear[] = [];
    let next = data;
    // 印のある控えも、間のものからは順にやり直す（古い備考で、新しい備考を上書きしないため）
    for (const c of changes.slice(from)) {
      next = redo(next, c.step);
      if (c.step.kind === "clear") clears.push({ file: c.step.file, isNew: isNew(c) });
    }
    if (saved.saveAll(next, restoredGame(game, clears, next.solvedCount))) {
      const applied = new Map(ledger.applied);
      for (const c of changes) if (!applied.has(c.id)) applied.set(c.id, now);
      const last = Math.max(ledger.last, changes.at(-1)?.at ?? 0);
      saved.saveLedger({ applied, unsent: ledger.unsent, last });
      count = next.records.filter((r) => !before.has(recordKey(r))).length;
    }
  }
  return { available: true, count, tidied: tidy(log, saved, line, ledger, now).catch(() => {}) };
}

/**
 * 帳面にだけある変化を置き場所に書き、要らない控えを捨てる。ledger は、戻す前に読んだ帳面。捨てるのは次の 2 つ。
 * - 最後の「全部消す」より前の控え（消した記録や備考を残さないため）
 * - 印を付けて KEEP_MS を過ぎた控え。古い方から見て、残す控えに当たったら止める（途中だけ抜くと、
 *   やり直しで古い備考が勝つ）
 */
async function tidy(
  log: ChangeLogStore,
  saved: SavedData,
  line: Timeline,
  ledger: Ledger,
  now: number,
): Promise<void> {
  const { changes, orders, onlyInLedger, unreadable } = line;
  const old = (markedAt: number | undefined) => markedAt !== undefined && now - markedAt > KEEP_MS;
  const erased = changes.findLastIndex((c) => c.step.kind === "erase");
  const stop = changes.findIndex((c) => !old(ledger.applied.get(c.id)));
  const gone = new Set(
    changes.slice(0, Math.max(erased, stop < 0 ? changes.length : stop)).map((c) => c.id),
  );
  const remove = [...gone].flatMap((id) => orders.get(id) ?? []);
  const add = onlyInLedger.filter((v) => !gone.has(String(idOf(v))));
  if (remove.length > 0 || add.length > 0) await log.update(remove, add);

  const settled = new Set(changes.map((c) => c.id));
  const left = new Set(changes.map((c) => c.id).filter((id) => !gone.has(id)));
  const current = saved.loadLedger();
  const next: Ledger = {
    // 控えの無くなった印を外す。新しい印は、ほかのタブが控えを書いている途中かもしれないので残す
    applied: new Map(
      [...current.applied].filter(([id, at]) => left.has(id) || unreadable.has(id) || !old(at)),
    ),
    unsent: current.unsent.filter((v) => !settled.has(String(idOf(v)))),
    last: current.last,
  };
  if (serializeLedger(next) !== serializeLedger(current)) saved.saveLedger(next);
}

/** 記録が変わるたびに、控えを書く */
export class ChangeRecorder {
  private readonly log: ChangeLogStore;
  private readonly saved: SavedData;
  private readonly now: () => number;
  /** 重ならない文字を作る */
  private readonly newId: () => string;

  constructor(log: ChangeLogStore, saved: SavedData, now: () => number, newId: () => string) {
    this.log = log;
    this.saved = saved;
    this.now = now;
    this.newId = newId;
  }

  /**
   * 変化を保存したすぐあとに呼ぶ。ok は、全部保存できたか（できていなければ印を付けず、次に開いたときに控えから戻す）。
   * 控えを書けたら true。書けなくても失敗（reject）しない（守りが弱くなるだけで、今までどおり遊べる）
   */
  async record(change: RecordChange, ok: boolean): Promise<boolean> {
    const now = this.now();
    const ledger = this.saved.loadLedger();
    const id = this.newId();
    const at = Math.max(now, ledger.last + 1);
    const value = { id, at, ...change };
    // 前に書けなかった分があれば、一緒に書く。全部消したら、前の変化は残さない（消した記録や備考を残さないため）
    const unsent = change.kind === "erase" ? [value] : limit([...ledger.unsent, value]);
    this.saved.saveLedger({
      applied: ok ? new Map(ledger.applied).set(id, now) : ledger.applied,
      unsent,
      last: at,
    });
    try {
      await (change.kind === "erase" ? this.log.restart(value) : this.log.update([], unsent));
    } catch {
      return false;
    }
    const sent = new Set(unsent.map(idOf));
    const after = this.saved.loadLedger();
    this.saved.saveLedger({
      ...after,
      unsent: after.unsent.filter((v) => !sent.has(idOf(v))),
    });
    return true;
  }
}
