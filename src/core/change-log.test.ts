import { describe, expect, it } from "vitest";
import { boardCodeLength } from "./board.ts";
import {
  type ChangeLogStore,
  ChangeRecorder,
  clearChange,
  eraseChange,
  KEEP_MS,
  parseLedger,
  type RecordChange,
  restoreChanges,
  type SavedData,
  type StoredChange,
  serializeLedger,
  UNSENT_MAX,
} from "./change-log.ts";
import { changeNote } from "./notes.ts";
import {
  type ClearRecord,
  compareWin,
  exportText,
  importRecords,
  parseExport,
  type RecordsData,
  recordKey,
} from "./records.ts";
import { seededRandom } from "./test-support.ts";

const DAY = 24 * 60 * 60 * 1000;
const START = 1766600000000;

/** 6×6 の盤面の符号。k ごとに別の盤面 */
const board = (k: number) => String(k).padStart(boardCodeLength(6), "A");
const EMPTY: RecordsData = {
  solvedCount: 0,
  records: [],
  boards: new Map(),
  notes: new Map(),
  received: new Map(),
};

/** localStorage の代わり。clone で写しを取り、「巻き戻り」に使う */
class Saved implements SavedData {
  data: RecordsData = EMPTY;
  ledger = serializeLedger(parseLedger(null));
  clone(): Saved {
    const c = new Saved();
    c.data = this.data;
    c.ledger = this.ledger;
    return c;
  }
  loadAll() {
    return { data: this.data, game: null };
  }
  saveAll(data: RecordsData): boolean {
    this.data = data;
    return true;
  }
  loadLedger() {
    return parseLedger(this.ledger);
  }
  saveLedger(l: Parameters<SavedData["saveLedger"]>[0]): boolean {
    this.ledger = serializeLedger(l);
    return true;
  }
}

class Log implements ChangeLogStore {
  items: StoredChange[] = [];
  available = true;
  private order = 0;
  async readAll() {
    return this.available ? [...this.items] : null;
  }
  async update(remove: readonly number[], add: readonly unknown[]) {
    if (!this.available) throw new Error("使えません");
    this.items = this.items.filter((c) => !remove.includes(c.order));
    for (const value of add) this.items.push({ order: ++this.order, value });
  }
  async restart(value: unknown) {
    await this.update(
      this.items.map((c) => c.order),
      [value],
    );
  }
}

/** 記録を変える操作。画面（app.ts）と同じく、保存してあるものを変えて保存し、控えに知らせる */
class Player {
  saved = new Saved();
  readonly log = new Log();
  now = START;
  private ids = 0;

  async change(next: RecordsData, change: RecordChange): Promise<void> {
    this.saved.data = next;
    const recorder = new ChangeRecorder(
      this.log,
      this.saved,
      () => this.now,
      () => `id-${++this.ids}`,
    );
    await recorder.record(change, true);
  }
  clear(k: number): Promise<void> {
    const rec: ClearRecord = { at: this.now, n: 6, d: 1, t: 60000, h: 0 };
    const next = afterClear(this.saved.data, rec, k);
    return this.change(next, clearChange(rec, next));
  }
  note(rec: ClearRecord, memo: string): Promise<void> {
    const next = afterNote(this.saved.data, rec, memo);
    const key = recordKey(rec);
    return this.change(next, { kind: "note", key, note: next.notes?.get(key) ?? null });
  }
  erase(): Promise<void> {
    const change = eraseChange(this.saved.data, this.now);
    return this.change(afterErase(this.saved.data), change);
  }
  import(text: string): Promise<void> {
    return this.change(afterImport(this.saved.data, text), { kind: "import", text });
  }
  async open(): Promise<number> {
    const { count, tidied } = await restoreChanges(this.log, this.saved, this.now);
    await tidied;
    return count;
  }
}

function afterClear(data: RecordsData, rec: ClearRecord, k: number): RecordsData {
  const code = board(k);
  const first = compareWin(data.records, rec, data.boards, code).kind === "first";
  return {
    ...data,
    solvedCount: data.solvedCount + (first ? 1 : 0),
    records: [...data.records, rec],
    boards: new Map(data.boards).set(recordKey(rec), code),
  };
}
function afterNote(data: RecordsData, rec: ClearRecord, memo: string): RecordsData {
  return { ...data, notes: changeNote(data.notes ?? new Map(), recordKey(rec), { memo }) };
}
function afterErase(data: RecordsData): RecordsData {
  return { ...EMPTY, solvedCount: data.solvedCount };
}
function afterImport(data: RecordsData, text: string): RecordsData {
  const file = parseExport(text);
  if (file === null) throw new Error("読めないファイル");
  return importRecords(data, file).data;
}

/** 比べやすい形。「クリア ○ 問」は別に比べる */
function shape(data: RecordsData) {
  const sorted = <T>(m: ReadonlyMap<string, T> | undefined) =>
    [...(m ?? [])].sort(([a], [b]) => (a < b ? -1 : 1));
  return {
    records: data.records.map(recordKey).sort(),
    boards: sorted(data.boards),
    notes: sorted(data.notes),
  };
}

const old: ClearRecord = { at: START - 90 * DAY, n: 6, d: 1, t: 99000, h: 1 };
const FILE = exportText(
  { ...EMPTY, solvedCount: 1, records: [old], boards: new Map([[recordKey(old), board(900)]]) },
  new Date(START),
);

describe("記録の変化の控え", () => {
  it("記録に入れて 7 日を過ぎた控えだけを片付ける", async () => {
    const p = new Player();
    await p.clear(1);
    p.now += 2 * DAY;
    await p.clear(2);
    p.now += 6 * DAY;
    const before = shape(p.saved.data);
    const [, second] = p.log.items;
    await p.open();
    expect(p.log.items).toEqual([second]);
    expect(shape(p.saved.data)).toEqual(before);
    expect([...p.saved.loadLedger().applied.keys()]).toEqual(["id-2"]);
    expect(KEEP_MS).toBe(7 * DAY);
  });

  it("片付けは、残す控えに当たったら止める（途中だけ抜くと、古い備考に戻るため）", async () => {
    const p = new Player();
    await p.clear(1);
    const [rec] = p.saved.data.records;
    if (rec === undefined) throw new Error("記録がありません");
    await p.note(rec, "古い");
    const { applied, ...rest } = p.saved.loadLedger();
    await p.note(rec, "新しい");
    // 「古い」の印だけが抜けた帳面（2 つのタブが同時に書いたときなど）
    const marks = new Map(p.saved.loadLedger().applied);
    marks.delete("id-2");
    p.saved.saveLedger({ ...rest, applied: marks });
    expect(applied.size).toBe(2);

    p.now += 8 * DAY;
    await p.open();
    expect(p.log.items.map((c) => (c.value as { id: string }).id)).toEqual(["id-2", "id-3"]);
    expect(p.saved.data.notes?.get(recordKey(rec))).toEqual({ memo: "新しい" });
  });

  it("読んだあとでほかのタブが足した控えがあれば、読み直してからやり直す", async () => {
    const p = new Player();
    await p.clear(1);
    const [rec] = p.saved.data.records;
    if (rec === undefined) throw new Error("記録がありません");
    const before = p.saved.clone();
    await p.note(rec, "古い");
    p.saved = before;
    // 1 回目に読んだ直後に、ほかのタブが「新しい」と書く
    const readAll = p.log.readAll.bind(p.log);
    let reads = 0;
    p.log.readAll = async () => {
      const all = await readAll();
      if (++reads === 1) await p.note(rec, "新しい");
      return all;
    };
    await p.open();
    expect(p.saved.data.notes?.get(recordKey(rec))).toEqual({ memo: "新しい" });
  });

  it("時計が戻っても、消した記録は戻らず、消したあとの変化が勝つ", async () => {
    const p = new Player();
    await p.clear(1);
    const before = p.saved.clone();
    p.now -= DAY;
    await p.erase();
    p.saved = before.clone();
    expect(await p.open()).toBe(0);
    expect(p.saved.data.records).toEqual([]);
  });

  it("書き終わっていない変化は、決めた量を超えたら古い方から捨てる", async () => {
    const p = new Player();
    p.log.available = false;
    const long = exportText({ ...EMPTY, records: [old] }, new Date(START)).padEnd(200_000);
    for (let i = 0; i < 4; i++) await p.import(long);
    const ids = p.saved.loadLedger().unsent.map((v) => (v as { id: string }).id);
    expect(ids).toEqual(["id-3", "id-4"]);
    expect(p.saved.ledger.length).toBeLessThan(UNSENT_MAX + 1000);
  });

  it("壊れた帳面は空とみなす", () => {
    const empty = { applied: new Map(), unsent: [], last: 0 };
    for (const raw of [null, "{", "3", "[]", '{"applied":3,"unsent":4,"last":"x"}'])
      expect(parseLedger(raw)).toEqual(empty);
    const ledger = { applied: new Map([["a", 1]]), unsent: [{ id: "b" }], last: 5 };
    expect(parseLedger(serializeLedger(ledger))).toEqual(ledger);
  });

  // 急に終わると、最後に控えに書けてからあとの、どこかの時点に巻き戻る。控えを使えない回の変化は、
  // 巻き戻れば控えにも残らないので、その回より前には巻き戻さない（守れない範囲。design.md）
  it("どんな順に操作して急に終わっても、起きた順にやった結果と同じになる", async () => {
    for (let seed = 1; seed <= 400; seed++) {
      const random = seededRandom(seed);
      const pick = (n: number) => Math.floor(random() * n);
      const p = new Player();
      let truth = EMPTY;
      let everUnavailable = false;
      let points = [p.saved.clone()];
      const steps: string[] = [];
      for (let i = 0; i < 25; i++) {
        p.now += 1000 + pick(3) * DAY;
        const records = p.saved.data.records;
        const rec = records[pick(records.length || 1)];
        const what = pick(9);
        if (what <= 2) {
          const k = pick(4);
          steps.push(`クリア ${k}`);
          await p.clear(k);
          truth = afterClear(truth, { at: p.now, n: 6, d: 1, t: 60000, h: 0 }, k);
        } else if (what === 3 && rec !== undefined) {
          steps.push(`備考 ${i}`);
          await p.note(rec, `文${i}`);
          // 巻き戻って見えていただけの、消したはずの記録に書いた備考は、記録と一緒に消える
          if (truth.records.some((r) => recordKey(r) === recordKey(rec)))
            truth = afterNote(truth, rec, `文${i}`);
        } else if (what === 4) {
          steps.push("全部消す");
          await p.erase();
          truth = afterErase(truth);
        } else if (what === 5) {
          steps.push("読み込み");
          await p.import(FILE);
          truth = afterImport(truth, FILE);
        } else {
          if (what >= 7) p.saved = (points[pick(points.length)] ?? p.saved).clone();
          p.log.available = pick(4) > 0;
          steps.push(
            `${what >= 7 ? "急に終わって" : ""}開く${p.log.available ? "" : "（控えなし）"}`,
          );
          if (p.log.available) points = [];
          else everUnavailable = true;
          await p.open();
          if (p.log.available)
            expect(shape(p.saved.data), `種 ${seed}: ${steps.join("、")}`).toEqual(shape(truth));
          if (p.log.available && !everUnavailable)
            expect(p.saved.data.solvedCount, `種 ${seed}`).toBe(truth.solvedCount);
        }
        // 控えが使えない回は、その回の今にしか巻き戻らない
        if (!p.log.available) points = [];
        points.push(p.saved.clone());
      }
    }
  });
});
