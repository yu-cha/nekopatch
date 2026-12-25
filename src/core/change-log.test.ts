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
  canRead = true;
  canWrite = true;
  private order = 0;
  async readAll() {
    return this.canRead ? [...this.items] : null;
  }
  async update(remove: readonly number[], add: readonly unknown[]) {
    if (!this.canWrite) throw new Error("使えません");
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

function first(p: Player): ClearRecord {
  const [rec] = p.saved.data.records;
  if (rec === undefined) throw new Error("記録がありません");
  return rec;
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

  it("時計が戻っても、消した記録は戻らない", async () => {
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
    p.log.canWrite = false;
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

  it("読めないが書けた回のあとも、起きた順に並べる", async () => {
    const p = new Player();
    await p.clear(1);
    const rec = first(p);
    const before = p.saved.clone();
    p.log.canWrite = false;
    p.now += 60000;
    await p.note(rec, "古い");
    // 次の回は、読むのは時間切れ、書くのはできる。前に書けなかった分も一緒に書く
    p.log.canWrite = true;
    p.log.canRead = false;
    p.now += 60000;
    await p.open();
    await p.note(rec, "新しい");
    expect(p.saved.loadLedger().unsent).toEqual([]);
    // 置き場所の並びが前後しても、日時の順にやり直す
    p.log.items.reverse();
    p.log.canRead = true;
    p.saved = before;
    await p.open();
    expect(p.saved.data.notes?.get(recordKey(rec))).toEqual({ memo: "新しい" });
  });

  it("時計が戻った回の備考も、あとに書いた方が勝つ", async () => {
    const p = new Player();
    await p.clear(1);
    const rec = first(p);
    const before = p.saved.clone();
    await p.note(rec, "古い");
    p.now -= DAY;
    await p.note(rec, "新しい");
    p.saved = before.clone();
    await p.open();
    expect(p.saved.data.notes?.get(recordKey(rec))).toEqual({ memo: "新しい" });
    // 戻したあとに書いたものは、さらに新しい
    const restored = p.saved.clone();
    await p.note(rec, "もっと新しい");
    p.saved = before.clone();
    await p.open();
    expect(p.saved.data.notes?.get(recordKey(rec))).toEqual({ memo: "もっと新しい" });
    expect(restored.loadLedger().applied.size).toBe(3);
  });

  it("控えに書けなかった変化は、次に開いて書けなくても帳面に残る", async () => {
    const p = new Player();
    p.log.canWrite = false;
    await p.clear(1);
    await p.open();
    expect(p.saved.loadLedger().unsent).toHaveLength(1);
    p.log.canWrite = true;
    await p.open();
    expect(p.saved.loadLedger().unsent).toEqual([]);
    expect(p.log.items).toHaveLength(1);
  });

  it("控えが使えない回に別の盤面をクリアしても、クリアの数は両方の分", async () => {
    const p = new Player();
    p.saved.data = { ...EMPTY, solvedCount: 812 };
    const before = p.saved.clone();
    await p.clear(1);
    p.saved = before;
    p.log.canRead = false;
    p.now += 60000;
    await p.open();
    await p.clear(2);
    p.log.canRead = true;
    p.now += 60000;
    await p.open();
    expect(p.saved.data.records).toHaveLength(2);
    expect(p.saved.data.solvedCount).toBe(814);
  });

  it("あとの版が書いた知らない種類の控えは、控えも印も消さない", async () => {
    const p = new Player();
    await p.clear(1);
    p.log.items.push({ order: 99, value: { id: "future", at: START, kind: "future" } });
    const ledger = p.saved.loadLedger();
    p.saved.saveLedger({ ...ledger, applied: new Map(ledger.applied).set("future", START) });
    p.now += 8 * DAY;
    await p.open();
    expect(p.log.items.map((c) => c.order)).toEqual([99]);
    expect([...p.saved.loadLedger().applied.keys()]).toEqual(["future"]);
  });

  it("決めた量を超える大きい読み込みも、一番新しい 1 つは帳面に残す", async () => {
    const p = new Player();
    p.log.canWrite = false;
    await p.import(FILE.padEnd(UNSENT_MAX + 1));
    expect(p.saved.loadLedger().unsent).toHaveLength(1);
  });

  // 急に終わると、印を付けて 7 日以内の、どこかの時点に巻き戻る（何回か開いた前のこともある）。
  // 控えに書けなかった変化は、巻き戻ればどこにも残らないので、その前には巻き戻さない（守れない範囲。design.md）
  it("どんな順に操作して急に終わっても、起きた順にやった結果と同じになる", async () => {
    let deep = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const random = seededRandom(seed);
      const pick = (n: number) => Math.floor(random() * n);
      const step = seed % 2 === 0 ? DAY : 60000;
      const p = new Player();
      let truth = EMPTY;
      let unsentFrom: number | null = null;
      let everFailed = false;
      let opens = 0;
      let points = [{ t: p.now, saved: p.saved.clone(), opens }];
      const steps: string[] = [];
      for (let i = 0; i < 40; i++) {
        p.now += 1000 + pick(3) * step;
        const records = p.saved.data.records;
        const rec = records[pick(records.length || 1)];
        const what = pick(10);
        let changed = true;
        if (what <= 2) {
          const k = pick(4);
          steps.push(`クリア ${k}`);
          await p.clear(k);
          truth = afterClear(truth, { at: p.now, n: 6, d: 1, t: 60000, h: 0 }, k);
        } else if (what === 3 && rec !== undefined) {
          const memo = pick(4) === 0 ? "" : `文${i}`;
          steps.push(`備考「${memo}」`);
          await p.note(rec, memo);
          // 巻き戻って見えていただけの、消したはずの記録に書いた備考は、記録と一緒に消える
          if (truth.records.some((r) => recordKey(r) === recordKey(rec)))
            truth = afterNote(truth, rec, memo);
        } else if (what === 4) {
          steps.push("全部消す");
          await p.erase();
          truth = afterErase(truth);
        } else if (what === 5) {
          steps.push("読み込み");
          await p.import(FILE);
          truth = afterImport(truth, FILE);
        } else {
          changed = false;
          if (what >= 7) {
            const from = unsentFrom ?? 0;
            const able = points.flatMap(({ t }, j) =>
              j >= from && p.now - t <= KEEP_MS ? [j] : [],
            );
            const j = able[pick(able.length || 1)];
            const point = j === undefined ? undefined : points[j];
            if (j !== undefined && point !== undefined) {
              p.saved = point.saved.clone();
              if (opens > point.opens) deep++;
              steps.push(`${points.length - 1 - j} つ前に巻き戻る`);
              points = points.slice(0, j + 1);
            }
          }
          const mode = pick(8);
          p.log.canRead = mode > 1;
          p.log.canWrite = mode !== 0 && mode !== 2;
          if (mode <= 2) everFailed = true;
          steps.push(`開く（読む ${p.log.canRead}、書く ${p.log.canWrite}）`);
          await p.open();
          opens++;
          if (p.log.canRead) {
            if (p.log.canWrite) unsentFrom = null;
            const where = `種 ${seed}: ${steps.join("、")}`;
            expect(shape(p.saved.data), where).toEqual(shape(truth));
            if (!everFailed) expect(p.saved.data.solvedCount, where).toBe(truth.solvedCount);
          }
        }
        points.push({ t: p.now, saved: p.saved.clone(), opens });
        if (changed && !p.log.canWrite) unsentFrom = points.length - 1;
      }
    }
    expect(deep).toBeGreaterThan(100);
  });
});
