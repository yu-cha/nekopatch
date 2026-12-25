// 画面の動き。元の nekopatch.html（2026-10-21 に受け取ったもの）の画面の処理を写したもの。
// 遊び方と見た目は変えない（ナンとの合意 2026-10-21 の 6）。足したのは「記録」の画面の、保存の状態と書き出し・読み込み。
// 2026-10-23 に、同じ盤面をもう一度遊ぶ仕組み（記録の一覧の「遊ぶ」、並べ替え、クリアの画面の「もう一度この盤面」）を足した。
// 2026-10-23 に、記録の備考（ひと言と「難」）と「自動×」の印（クリアの画面の書く欄、記録の一覧の ✎）を足した。
// ナンが書いた備考の文は、HTML の文字列に混ぜず、要素を作ったあとで textContent か value で入れる（判断 c995）。
// 2026-10-25 に、盤面をほかの人に送る仕組み（「送る」、送られてきた盤面の案内、送ってくれた人との比べ）を足した（判断 73b0）。
// 2026-10-25 に、記録の一覧の年の見出しと、盤面の欄を押したときの詳しい情報を足し、一覧の行を短くした（「遊」「送」、初回とベストを 1 つの欄に）。
// 2026-12-25 に、急に終わっても最後のクリアを失わないよう、記録が変わるたびに控えへ知らせるようにした（判断 9fba）。
// 開くのは launch.ts の launch から（控えから記録を戻したあとで、startApp を呼ぶ）。
// ブラウザの機能（保存、問題作りの Worker、保存領域の頼み、ファイルの書き出し）は env を通して使い、テストでは偽物に差し替える。

import {
  attacks,
  type BoardSort,
  boardId,
  boardLabel,
  boardPlays,
  boardRows,
  type Category,
  type CellState,
  type ChangeLogStore,
  ChangeRecorder,
  type ClearRecord,
  changeNote,
  clearChange,
  compareWin,
  conflicts,
  encodeBoard,
  eraseChange,
  exportFileName,
  exportText,
  formatTime as fmt,
  hasRemark,
  historyRows,
  importRecords,
  LEVEL_NAMES,
  LEVELS,
  type NoteChange,
  nextHint,
  type PlayingPuzzle,
  type Puzzle,
  parseExport,
  parseShareFragment,
  REGION_NAMES,
  type Received,
  type RecordChange,
  type RecordNote,
  recordKey,
  restorePuzzle,
  type SenderScore,
  type SharedBoard,
  SIZES,
  scoreLabel,
  shareText,
  summarize,
  versusSender,
} from "../../core/index.ts";
import {
  type PersistApi,
  type PersistState,
  persistMessage,
  requestPersist,
} from "./persistence.ts";
import type { SaveStore } from "./save-store.ts";
import type { ShareResult } from "./share.ts";

export interface AppEnv {
  readonly store: SaveStore;
  /** 記録の変化の控えの置き場所 */
  readonly changeLog: ChangeLogStore;
  /** 重ならない文字を作る（控えの名前） */
  newId(): string;
  /** 確かめ用のページか */
  readonly trial: boolean;
  /** 問題を作る（Worker で作る。ページの動きを止めないため） */
  generate(N: number, diff: number): Promise<Puzzle>;
  readonly persistApi: PersistApi | undefined;
  /** 文字をファイルにして、端末に保存させる */
  download(fileName: string, text: string): void;
  /** ほかのタブ（ホーム画面のアプリを含む）が保存データを書き換えたら、listener を呼ぶ */
  onStorageChange(listener: () => void, signal: AbortSignal): void;
  now(): number;
  /** ブラウザの確かめの窓（OK／キャンセル）を出し、OK なら true */
  confirm(message: string): boolean;
  /** 送るリンクの元にする、開いているページのアドレス（? と # の後ろを除いたもの） */
  readonly pageUrl: string;
  /** 開いたアドレスの # の後ろ（送られてきた盤面のリンク）。リンクでなければ null。読んだらアドレスから消す */
  takeLink(): string | null;
  /** 開いているページの # の後ろが変わったら、listener を呼ぶ */
  onLinkChange(listener: () => void, signal: AbortSignal): void;
  /** 送る文を、スマホの共有の画面に渡す（無ければ写す）。押した操作の中で呼ぶ */
  share(text: string): Promise<ShareResult>;
}

export interface App {
  /** 進行中の処理（問題作り、保存領域の頼み、ファイルの読み込み）が終わるのを待つ。テスト用 */
  whenIdle(): Promise<void>;
  /** 時計と、文書全体へのつなぎ（キー操作など）を止める。テスト用 */
  stop(): void;
}

/** 開いたとき、ゲームを始める前にしたこと（launch.ts） */
export interface Opening {
  /** 控えから戻した記録の件数 */
  readonly restored: number;
  /** 控えを読むのにかかった時間（ミリ秒）。読めなければ null */
  readonly readMs: number | null;
}

/** 控えから記録を戻したときの知らせ */
export const restoredMessage = (n: number) => `閉じる前のクリアの記録を ${n} 件、戻しました。`;

const DEFAULT_MESSAGE =
  "クリックで ×、もう一度で 猫、もう一度で 空白。<b>なぞると×を一気に</b>付けられます。";

export const IMPORT_MESSAGES = {
  unreadable: "このファイルは読み込めませんでした。今の記録はそのままです。",
  saveFailed: "記録を保存できませんでした。今の記録はそのままです。",
  noneAdded: "記録を読み込みました。同じ記録がもう入っていたので、増えた記録はありません。",
  added: (n: number) => `記録を読み込みました。増えた記録は ${n} 件です。`,
} as const;

export const PLAY_MESSAGES = {
  confirm: "もう一度押すと、遊びかけの盤面をやめて、この盤面を始めます。",
  broken: "この盤面は遊べませんでした。くろに相談してください。",
} as const;

/** クリアの画面の「保存」を押したあとの知らせ */
export const WIN_SAVED_MESSAGES = {
  saved: "保存しました",
  failed: "保存できませんでした。「記録」を見てください",
} as const;

/** 盤面を送ったあとの知らせ。共有の画面で送ったか閉じたときは、何も出さない */
export const SHARE_MESSAGES = {
  copied: "写しました。LINE などに貼ってください。",
  failed: "送れませんでした。くろに相談してください。",
} as const;

/** 送られてきた盤面の案内 */
export const SHARED_MESSAGES = {
  broken: "このリンクの盤面は開けませんでした。",
  busy: "遊ぶと、今の遊びかけの盤面はやめになります。",
} as const;

/** 「記録を全部消す」の最後の確かめ（ブラウザの確かめの窓） */
export const CLEAR_CONFIRM_MESSAGE =
  "記録を全部消します。消した記録は戻せません。本当に消しますか？";

/** 記録の一覧を、何行ずつ出すか */
const LIST_PAGE = 30;
/** 遊びかけのときの「遊ぶ」の確かめを、何ミリ秒待つか */
const PLAY_CONFIRM_MS = 5000;

/** 記録の一覧の並び。new は新しい順（1 回 1 行）、ほかは盤面ごと */
type ListSort = "new" | BoardSort;

type DragMode = "paint" | "erase" | "pendX" | "pendCat";

export function startApp(doc: Document, env: AppEnv, opening: Opening): App {
  function $<T extends HTMLElement = HTMLElement>(id: string): T {
    const el = doc.getElementById(id);
    if (el === null) throw new Error(`画面に #${id} がありません`);
    return el as T;
  }
  const boardEl = $("board");
  const sizeSel = $<HTMLSelectElement>("size");
  const diffSel = $<HTMLSelectElement>("diff");
  // 難しさの名前の出所を LEVEL_NAMES の 1 つにする（index.html の文字は、スクリプトが動くまでの表示）
  for (const o of diffSel.options) o.textContent = LEVEL_NAMES[Number(o.value)] ?? o.textContent;
  const autoX = $<HTMLInputElement>("autoX");
  const applyBtn = $<HTMLButtonElement>("applyBtn");
  const recPanel = $("recPanel");
  const recFile = $<HTMLInputElement>("recFile");
  const recSort = $<HTMLSelectElement>("recSort");
  const recFilter = $<HTMLSelectElement>("recFilter");
  const recList = $("recList");
  const winMemo = $<HTMLInputElement>("winMemo");
  const winHard = $<HTMLButtonElement>("winHard");

  const pending = new Set<Promise<unknown>>();
  const stopped = new AbortController();
  const listen = { signal: stopped.signal };
  function track(p: Promise<unknown>): void {
    pending.add(p);
    p.finally(() => pending.delete(p)).catch(() => {});
  }

  // ---------- 記録の変化の控え（判断 9fba） ----------
  const recorder = new ChangeRecorder(env.changeLog, env.store, env.now, env.newId);
  const msText = (ms: number | null) => (ms === null ? "できませんでした" : `${ms} ミリ秒`);
  /** 確かめ用のページにだけ、控えの速さを出す（ナンのスマホで、控えが使えているかを見るため） */
  function showTimes(writeMs: number | null | undefined): void {
    if (!env.trial) return;
    const written = writeMs === undefined ? "" : `、書く: ${msText(writeMs)}`;
    $("trialTimes").textContent = `控えを読む: ${msText(opening.readMs)}${written}`;
    $("trialTimes").hidden = false;
  }
  /** 記録を変えて保存したら、すぐあとに呼ぶ。ok は、全部保存できたか */
  function logChange(change: RecordChange, ok: boolean): void {
    const start = env.now();
    track(recorder.record(change, ok).then((done) => showTimes(done ? env.now() - start : null)));
  }

  // ---------- 問題作り ----------
  const cache = new Map<string, Promise<Puzzle>>();
  function prefetch(N: number, diff: number): void {
    const k = `${N}-${diff}`;
    if (!cache.has(k)) cache.set(k, env.generate(N, diff));
  }
  function takePuzzle(N: number, diff: number): Promise<Puzzle> {
    const k = `${N}-${diff}`;
    const p = cache.get(k) ?? env.generate(N, diff);
    cache.delete(k);
    return p;
  }

  // ---------- 状態 ----------
  let P: PlayingPuzzle | null = null;
  let st: CellState[] = [];
  let undo: CellState[][] = [];
  let redo: CellState[][] = [];
  let elapsed = 0;
  let startT = 0;
  let running = false;
  let won = false;
  let solvedCount = 0;
  let cellsEl: HTMLDivElement[] = [];
  let pendingStep: { readonly cells: readonly number[]; readonly to: 1 | 2 } | null = null;
  let hints = 0;
  let records: ClearRecord[] = env.store.loadRecords();
  let boards: Map<string, string> = env.store.loadBoards();
  let notes: Map<string, RecordNote> = env.store.loadNotes();
  let receivedBoards: Map<string, Received> = env.store.loadReceived();
  /** この問題で「猫の周りに自動で×」を ON のまま猫を置いたか（「戻す」「最初から」でも戻さない） */
  let autoXUsed = false;
  /** リンクの「この盤面を遊ぶ」で始めた問題なら、もらった盤面の印。そうでなければ null */
  let received: Received | null = null;
  /** いまクリアの画面に出している記録と盤面の符号（「この盤面を送る」で使う） */
  let lastWin: {
    readonly rec: ClearRecord;
    readonly code: string;
    readonly autoX: boolean;
  } | null = null;
  /** 送られてきた盤面の案内に出している盤面と、作り直した問題 */
  let offer: { readonly board: SharedBoard; readonly puzzle: Puzzle } | null = null;
  /** クリアの画面の書く欄が備考を書く記録の鍵。クリアの画面を出していなければ null */
  let winKey: string | null = null;
  /** 記録の一覧で ✎ を押して、書く欄を開いている記録の鍵 */
  let editingKey: string | null = null;
  /** 書く欄を開いているあいだに、ほかのタブで保存データが変わった（閉じたら一覧を作り直す） */
  let listStale = false;
  /**
   * 記録の一覧で、盤面の欄を押して詳しい情報を開いている単位（新しい順は記録の鍵、盤面ごとの並びは
   * `n|d|符号`）。閉じていれば null。開くのは 1 つだけ
   */
  let detailKey: string | null = null;
  let saveFailed = false;
  /** 問題作りの頼みの番号。あとから別の盤面を始めたら、前に頼んだ問題は使わない */
  let puzzleRequest = 0;
  let persistState: PersistState | null = null;

  const cellState = (i: number): CellState => st[i] ?? 0;
  const cellEl = (i: number): HTMLDivElement | undefined => cellsEl[i];

  function markSaved(ok: boolean): void {
    if (!ok) saveFailed = true;
    $("recSaveError").hidden = !saveFailed;
  }

  /**
   * ほかのタブで増えた記録とクリアの数を取り込む。同じゲームを 2 つのタブで開いていても、
   * 片方の古い写しで、もう片方の記録を上書きしないため（記録は保存してあるものが一番新しい）
   */
  function syncFromStore(): void {
    records = env.store.loadRecords();
    boards = env.store.loadBoards();
    notes = env.store.loadNotes();
    receivedBoards = env.store.loadReceived();
    solvedCount = Math.max(solvedCount, env.store.storedSolvedCount());
    $("solved").textContent = String(solvedCount);
  }

  /**
   * key の記録の備考と印を変えて保存する。ほかのタブが書いた分を消さないよう、保存してあるものを読み直してから変える。
   * 記録がもう無ければ（ほかのタブで全部消した）、書かない。保存できた（変える所が無かった）ら true
   */
  function updateNote(key: string, change: NoteChange): boolean {
    syncFromStore();
    if (!records.some((r) => recordKey(r) === key)) return false;
    const next = changeNote(notes, key, change);
    if (JSON.stringify(next.get(key)) === JSON.stringify(notes.get(key))) return true;
    notes = next;
    const ok = env.store.saveNotes(notes);
    markSaved(ok);
    logChange({ kind: "note", key, note: notes.get(key) ?? null }, ok);
    return ok;
  }

  function save(): boolean {
    solvedCount = Math.max(solvedCount, env.store.storedSolvedCount());
    const ok = env.store.saveGame({
      puzzle: P,
      st,
      elapsed: curElapsed(),
      won,
      solvedCount,
      hints,
      autoX: autoX.checked,
      autoXUsed,
      received,
      size: Number(sizeSel.value),
      diff: Number(diffSel.value),
    });
    markSaved(ok);
    return ok;
  }

  function curElapsed(): number {
    return elapsed + (running ? env.now() - startT : 0);
  }
  const timer = setInterval(() => {
    $("timer").textContent = fmt(curElapsed());
  }, 500);
  function startTimer(): void {
    // 送られてきた盤面の案内を出しているあいだと、画面を離れているあいだは、時間を進めない
    // （開く途中や問題を作る途中で離れると、隠れたまま始まることがある。戻ったら visibilitychange が始める）
    if (!running && !won && !doc.hidden && $("shared").hidden) {
      running = true;
      startT = env.now();
    }
  }
  function stopTimer(): void {
    if (running) {
      elapsed += env.now() - startT;
      running = false;
    }
  }
  doc.addEventListener(
    "visibilitychange",
    () => {
      if (doc.hidden) {
        // 書きかけの備考は、ほかのアプリに切り替えたときにも残す（決定を押していなくても）
        commitMemos();
        stopTimer();
        save();
      } else if (P !== null && !won) startTimer();
    },
    listen,
  );

  // ---------- 描く ----------
  function buildBoard(p: PlayingPuzzle): void {
    const N = p.N;
    boardEl.style.setProperty("--n", String(N));
    boardEl.innerHTML = "";
    cellsEl = [];
    const E = "var(--edge)";
    const w = N >= 9 ? 2.5 : 3;
    const regAt = (i: number) => p.reg[i];
    for (let i = 0; i < N * N; i++) {
      const r = Math.floor(i / N);
      const c = i % N;
      const g = regAt(i);
      const d = doc.createElement("div");
      d.className = "cell";
      d.dataset.i = String(i);
      d.setAttribute("role", "gridcell");
      d.style.background = `var(--r${g})`;
      const sh = ["inset 0 0 0 .5px rgba(0,0,0,.18)"];
      if (r > 0 && regAt(i - N) !== g) sh.push(`inset 0 ${w}px 0 ${E}`);
      if (r < N - 1 && regAt(i + N) !== g) sh.push(`inset 0 -${w}px 0 ${E}`);
      if (c > 0 && regAt(i - 1) !== g) sh.push(`inset ${w}px 0 0 ${E}`);
      if (c < N - 1 && regAt(i + 1) !== g) sh.push(`inset -${w}px 0 0 ${E}`);
      d.style.boxShadow = sh.join(",");
      boardEl.appendChild(d);
      cellsEl.push(d);
    }
  }

  function render(popSet?: ReadonlySet<number>): void {
    if (P === null) return;
    const p = P;
    const { bad, count } = conflicts(p, st);
    cellsEl.forEach((d, i) => {
      const v = cellState(i);
      const want = v === 2 ? "cat" : v === 1 ? "x" : "";
      if (d.dataset.v !== want) {
        d.dataset.v = want;
        d.innerHTML =
          v === 2
            ? '<svg viewBox="0 0 100 100"><use href="#catIcon"/></svg>'
            : v === 1
              ? '<svg viewBox="0 0 10 10"><use href="#xIcon"/></svg>'
              : "";
        d.classList.toggle("x", v === 1);
      }
      d.classList.toggle("bad", bad.has(i));
      d.classList.toggle("pop", popSet?.has(i) === true && v === 2);
      d.setAttribute(
        "aria-label",
        `${Math.floor(i / p.N) + 1}行${(i % p.N) + 1}列 ${REGION_NAMES[p.reg[i] ?? 0]} ${v === 2 ? "猫" : v === 1 ? "×" : "空白"}`,
      );
    });
    $("catCount").textContent = `${count}/${p.N}`;
    $<HTMLButtonElement>("undoBtn").disabled = undo.length === 0;
    $<HTMLButtonElement>("redoBtn").disabled = redo.length === 0;
    $("solved").textContent = String(solvedCount);
    if (!won && count === p.N && bad.size === 0) onWin(p);
  }
  function clearMarks(): void {
    for (const d of cellsEl) d.classList.remove("focus", "target", "wrong");
    pendingStep = null;
    applyBtn.hidden = true;
  }
  function say(html: string): void {
    $("msgText").innerHTML = html;
  }

  // ---------- 問題の始まりと終わり ----------
  function setPuzzle(p: Puzzle, diff: number, keepState: boolean): void {
    const playing: PlayingPuzzle = { N: p.N, reg: p.reg, cats: p.cats, level: p.level, diff };
    P = playing;
    won = false;
    winKey = null;
    lastWin = null;
    $("win").hidden = true;
    if (!keepState) {
      st = new Array<CellState>(playing.N * playing.N).fill(0);
      elapsed = 0;
      hints = 0;
      autoXUsed = false;
      received = null;
    }
    $("hintCount").textContent = String(hints);
    undo = [];
    redo = [];
    running = false;
    buildBoard(playing);
    clearMarks();
    render();
    say(DEFAULT_MESSAGE);
    if (!won) startTimer();
    $("timer").textContent = fmt(curElapsed());
    save();
    prefetch(playing.N, diff);
  }
  function newPuzzle(): void {
    commitWinMemo();
    const N = Number(sizeSel.value);
    const diff = Number(diffSel.value);
    const request = ++puzzleRequest;
    stopTimer();
    $("loading").hidden = false;
    $("win").hidden = true;
    track(
      takePuzzle(N, diff).then((p) => {
        if (request !== puzzleRequest) return;
        $("loading").hidden = true;
        setPuzzle(p, diff, false);
      }),
    );
  }
  /**
   * 前に遊んだ盤面か、送られてきた盤面を、何も置いていない状態から始める。大きさと難しさの選択も、その盤面に合わせる。
   * from は、送られてきた盤面のときの、もらった盤面の印
   */
  function replay(p: Puzzle, diff: number, from: Received | null = null): void {
    commitWinMemo();
    puzzleRequest++;
    stopTimer();
    sizeSel.value = String(p.N);
    diffSel.value = String(diff);
    $("loading").hidden = true;
    setPuzzle(p, diff, false);
    if (from !== null) {
      received = from;
      save();
    }
    boardEl.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }
  function versusPrev(diff: number): string {
    return diff < 0
      ? `前回より <span class="faster">${fmt(-diff)} 速い</span>`
      : diff > 0
        ? `前回より <span class="slower">${fmt(diff)} 遅い</span>`
        : "前回と同じタイム";
  }
  /** もらった盤面をクリアしたとき、クリアの画面に、送ってくれた人とのタイムの差を出す（秒の単位で比べる） */
  function showVersusSender(sender: SenderScore | null): void {
    const el = $("winVersus");
    el.hidden = sender === null;
    if (sender === null) return;
    const df = versusSender(elapsed, sender);
    const who = `送ってくれた人（${fmt(sender.time)}${sender.autoX ? "・自動×" : ""}）`;
    // 入れるのは数から作った文だけ
    el.innerHTML =
      df < 0
        ? `${who}より <span class="faster">${fmt(-df)} 速い！</span>`
        : df > 0
          ? `${who}より <span class="slower">${fmt(df)} 遅い</span>`
          : `${who}と同じタイム！`;
  }
  function onWin(p: PlayingPuzzle): void {
    won = true;
    stopTimer();
    syncFromStore();
    clearMarks();
    const lv = LEVEL_NAMES[p.diff] ?? "";
    const rec: ClearRecord = { at: env.now(), n: p.N, d: p.diff, t: elapsed, h: hints };
    const code = encodeBoard(p.N, p.reg);
    const cmp = compareWin(records, rec, boards, code);
    // 「クリア ○ 問」は、初めて解いた盤面の数（ナンとの合意 2026-10-23）
    if (cmp.kind === "first") solvedCount++;
    const key = recordKey(rec);
    // 盤面の形と、備考と印を先に保存する。どちらかの保存に失敗しても、記録は残る（もう一度遊べない、印が付かないだけ）
    boards.set(key, code);
    const boardSaved = env.store.saveBoards(boards);
    let noteSaved = true;
    if (autoXUsed) {
      notes = changeNote(notes, key, { autoX: true });
      noteSaved = env.store.saveNotes(notes);
    }
    let receivedSaved = true;
    if (received !== null) {
      receivedBoards.set(key, received);
      receivedSaved = env.store.saveReceived(receivedBoards);
    }
    records.push(rec);
    const recorded = env.store.saveRecords(records);
    const saved = boardSaved && noteSaved && receivedSaved && recorded;
    markSaved(saved);
    // クリア済みの盤面と「クリア ○ 問」も保存してから、控えに書く
    const gameSaved = save();
    logChange(
      clearChange(rec, { solvedCount, records, boards, notes, received: receivedBoards }),
      saved && gameSaved,
    );
    winKey = key;
    lastWin = { rec, code, autoX: autoXUsed };
    $("winShareMsg").hidden = true;
    showVersusSender(received?.sender ?? null);
    winMemo.value = "";
    winMemoShown = "";
    winHard.setAttribute("aria-pressed", "false");
    $("winSaved").hidden = true;
    showPrevNote(cmp.prev);
    $("winText").textContent =
      `${p.N}×${p.N}・${lv}　タイム ${fmt(elapsed)}　ヒント ${hints}回${autoXUsed ? "　自動×" : ""}`;
    let text: string;
    if (cmp.kind === "replay") {
      text = `この盤面 ${cmp.nth} 回目　${versusPrev(elapsed - cmp.prev.t)}　ベスト ${fmt(cmp.best)}`;
      if (cmp.isBest) text = `<b>この盤面の自己ベスト！</b>　${text}`;
    } else if (cmp.prev !== null) {
      text = `${versusPrev(elapsed - cmp.prev.t)}　平均 ${fmt(cmp.avg)}（${cmp.count}回）`;
      if (cmp.isBest) text = `<b>自己ベスト！</b>　${text}`;
    } else text = "この盤面・難しさで初めてのクリア！";
    $("winCompare").innerHTML = text;
    if (!recPanel.hidden) renderHist();
    $("win").hidden = false;
    say(
      recorded
        ? "全部の猫が見つかりました！"
        : "全部の猫が見つかりました！（記録を保存できませんでした。「記録」を見てください）",
    );
    $("solved").textContent = String(solvedCount);
  }

  // ---------- 盤面の操作 ----------
  function pushUndo(before: CellState[]): void {
    undo.push(before);
    if (undo.length > 300) undo.shift();
    redo = [];
  }
  /** 猫を置いたときに呼ぶ。「猫の周りに自動で×」が ON なら、周りに × を付け、この問題で使ったと覚える */
  function autoXAround(p: PlayingPuzzle, i: number): void {
    if (!autoX.checked) return;
    autoXUsed = true;
    for (const j of attacks(p.N, p.reg, i)) if (cellState(j) === 0) st[j] = 1;
  }
  let drag: {
    id: number;
    start: number;
    last: number;
    before: CellState[];
    mode: DragMode;
  } | null = null;
  function cellAt(x: number, y: number): number {
    const el = doc.elementFromPoint(x, y);
    const c = el?.closest<HTMLElement>(".cell");
    return c !== null && c !== undefined && boardEl.contains(c) ? Number(c.dataset.i) : -1;
  }
  boardEl.addEventListener("pointerdown", (e) => {
    if (won || P === null || e.button > 0) return;
    const i = cellAt(e.clientX, e.clientY);
    if (i < 0) return;
    e.preventDefault();
    boardEl.setPointerCapture(e.pointerId);
    clearMarks();
    startTimer();
    const before = st.slice();
    const s = cellState(i);
    let mode: DragMode;
    if (s === 0) {
      st[i] = 1;
      mode = "paint";
    } else if (s === 1) mode = "pendX";
    else mode = "pendCat";
    drag = { id: e.pointerId, start: i, last: i, before, mode };
    render();
  });
  function visit(i: number): void {
    if (drag === null || P === null || i < 0 || i === drag.last) return;
    // 指を速く動かしたときに飛んだマスを、まっすぐ埋める
    const N = P.N;
    const a = drag.last;
    const ar = Math.floor(a / N);
    const ac = a % N;
    const br = Math.floor(i / N);
    const bc = i % N;
    const steps = Math.max(Math.abs(br - ar), Math.abs(bc - ac));
    const path: number[] = [];
    for (let k = 1; k <= steps; k++) {
      const r = Math.round(ar + ((br - ar) * k) / steps);
      const c = Math.round(ac + ((bc - ac) * k) / steps);
      path.push(r * N + c);
    }
    drag.last = i;
    if (drag.mode === "pendX") {
      drag.mode = "erase";
      st[drag.start] = 0;
    } else if (drag.mode === "pendCat") drag.mode = "paint";
    for (const j of path) {
      if (drag.mode === "paint" && cellState(j) === 0) st[j] = 1;
      else if (drag.mode === "erase" && cellState(j) === 1) st[j] = 0;
    }
    render();
  }
  boardEl.addEventListener("pointermove", (e) => {
    if (drag === null || e.pointerId !== drag.id) return;
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of evs.length > 0 ? evs : [e]) visit(cellAt(ev.clientX, ev.clientY));
  });
  function endDrag(e: PointerEvent): void {
    if (drag === null || e.pointerId !== drag.id || P === null) return;
    const d = drag;
    const pop = new Set<number>();
    if (d.mode === "pendX") {
      st[d.start] = 2;
      pop.add(d.start);
      autoXAround(P, d.start);
    } else if (d.mode === "pendCat") st[d.start] = 0;
    if (st.some((v, k) => v !== d.before[k])) pushUndo(d.before);
    drag = null;
    render(pop);
    save();
  }
  boardEl.addEventListener("pointerup", endDrag);
  boardEl.addEventListener("pointercancel", endDrag);
  boardEl.addEventListener("contextmenu", (e) => e.preventDefault());

  function doUndo(): void {
    if (won) return;
    const prev = undo.pop();
    if (prev === undefined) return;
    redo.push(st.slice());
    st = prev;
    clearMarks();
    render();
    save();
  }
  function doRedo(): void {
    if (won) return;
    const next = redo.pop();
    if (next === undefined) return;
    undo.push(st.slice());
    st = next;
    clearMarks();
    render();
    save();
  }
  $("undoBtn").onclick = doUndo;
  $("redoBtn").onclick = doRedo;
  $("clearXBtn").onclick = () => {
    if (won) return;
    const b = st.slice();
    st = st.map((v) => (v === 1 ? 0 : v));
    if (st.some((v, k) => v !== b[k])) pushUndo(b);
    clearMarks();
    render();
    save();
  };
  let resetArmed = 0;
  $("resetBtn").onclick = () => {
    if (won) return;
    if (env.now() - resetArmed > 3000) {
      resetArmed = env.now();
      say("もう一度「最初から」を押すと、盤面を全部消します。");
      return;
    }
    resetArmed = 0;
    const b = st.slice();
    st = st.map(() => 0);
    pushUndo(b);
    clearMarks();
    render();
    save();
    say("盤面を消しました。「戻す」で元に戻せます。");
  };
  $("newBtn").onclick = newPuzzle;
  $("winNext").onclick = newPuzzle;
  $("winRetry").onclick = () => {
    if (P !== null && won) replay(P, P.diff);
  };
  sizeSel.onchange = () => {
    prefetch(Number(sizeSel.value), Number(diffSel.value));
    newPuzzle();
  };
  diffSel.onchange = () => {
    prefetch(Number(sizeSel.value), Number(diffSel.value));
    newPuzzle();
  };
  autoX.onchange = save;

  // ---------- 盤面を送る（ナンとの合意 2026-10-25、判断 73b0） ----------
  /** 送る文を共有の画面に渡し、写したか、送れなかったときだけ show で知らせる（送ったか閉じたら null） */
  function sendBoard(b: SharedBoard, show: (text: string | null) => void): void {
    show(null);
    // 共有の画面は、押した操作の中で出す（あとから出すと、ブラウザに止められる）
    track(
      env
        .share(shareText(env.pageUrl, b))
        .then((r) =>
          show(
            r === "copied" ? SHARE_MESSAGES.copied : r === "failed" ? SHARE_MESSAGES.failed : null,
          ),
        ),
    );
  }
  function showWinShareMessage(text: string | null): void {
    const el = $("winShareMsg");
    el.textContent = text ?? "";
    el.hidden = text === null;
  }
  /** いまクリアした記録の、タイムとヒントの回数と自動×を付けて送る */
  function sendLastWin(): void {
    if (lastWin === null) return;
    const { rec, code, autoX: ax } = lastWin;
    sendBoard(
      { n: rec.n, d: rec.d, code, sender: { time: rec.t, hints: rec.h, autoX: ax } },
      showWinShareMessage,
    );
  }
  $("winShare").onclick = sendLastWin;
  // 盤面の下の「送る」。クリアしていなければタイムを付けず、クリアしたあとはクリアの画面と同じ
  $("shareBtn").onclick = () => {
    if (P === null) return;
    if (won) {
      sendLastWin();
      return;
    }
    const p = P;
    sendBoard({ n: p.N, d: p.diff, code: encodeBoard(p.N, p.reg), sender: null }, (text) => {
      if (text !== null) say(text);
      else {
        // 前に出した送るときの知らせだけを消す（ヒントの文などは消さない）
        const shown = $("msgText").textContent;
        if (shown === SHARE_MESSAGES.copied || shown === SHARE_MESSAGES.failed)
          say(DEFAULT_MESSAGE);
      }
    });
  };

  // ---------- 送られてきた盤面の案内 ----------
  /** リンクの # の後ろを読み、送られてきた盤面の案内を出す。null（リンクでない）なら何もしない */
  function openLink(fragment: string | null): void {
    if (fragment === null) return;
    offer = parseShareFragment(fragment);
    // 遊んでいる途中（クリアしていない盤面に、猫か × を置いている）なら、やめになることを書き添える
    const busy = P !== null && !won && st.some((v) => v !== 0);
    const sender = offer?.board.sender ?? null;
    $("sharedBoard").textContent =
      offer === null
        ? SHARED_MESSAGES.broken
        : `${boardLabel(offer.board.n, offer.board.d)}　${boardId(offer.board.n, offer.board.code)}`;
    $("sharedSender").textContent = sender === null ? "" : `送ってくれた人: ${scoreLabel(sender)}`;
    $("sharedSender").hidden = sender === null;
    $("sharedBusy").hidden = offer === null || !busy;
    $("sharedPlay").hidden = offer === null;
    $("sharedNo").textContent = offer === null ? "閉じる" : "やめる";
    $("shared").hidden = false;
    // 案内を出しているあいだは、時間を止める
    stopTimer();
    save();
  }
  $("sharedNo").onclick = () => {
    $("shared").hidden = true;
    offer = null;
    if (P !== null && !won) startTimer();
  };
  $("sharedPlay").onclick = () => {
    const o = offer;
    if (o === null) return;
    $("shared").hidden = true;
    offer = null;
    replay(o.puzzle, o.board.d, { sender: o.board.sender });
  };

  // ---------- 備考と印（ナンとの合意 2026-10-23） ----------
  /** 備考（「難」の印と文）を el の後ろに足す。文は textContent で入れる（HTML として扱わない） */
  function appendRemark(el: HTMLElement, note: RecordNote): void {
    if (note.hard === true) {
      const mark = doc.createElement("span");
      mark.className = "hard";
      mark.textContent = "難";
      el.append(mark);
      if (note.memo !== undefined) el.append(" ");
    }
    if (note.memo !== undefined) el.append(note.memo);
  }
  /** クリアの画面に、比べている前回の記録の備考を出す。前回が無いか、備考が無ければ出さない */
  function showPrevNote(prev: ClearRecord | null): void {
    const el = $("winPrevNote");
    const note = prev === null ? undefined : notes.get(recordKey(prev));
    el.textContent = "";
    el.hidden = note === undefined || !hasRemark(note);
    if (note === undefined || el.hidden) return;
    el.append("前回の備考: ");
    appendRemark(el, note);
  }
  /** 欄に出してから変えていない文（変えていなければ保存しない。ほかの所で書いた備考を、空の欄で消さないため） */
  let winMemoShown = "";
  /** クリアの画面の欄の文を保存する。保存できた（変えていなかった）ら true */
  function commitWinMemo(): boolean {
    if (winKey === null) return false;
    if (winMemo.value === winMemoShown) return true;
    const ok = updateNote(winKey, { memo: winMemo.value });
    winMemoShown = notes.get(winKey)?.memo ?? "";
    winMemo.value = winMemoShown;
    if (!recPanel.hidden && editingKey === null) renderList();
    return ok;
  }
  winMemo.addEventListener("change", () => commitWinMemo());
  // 「保存」を押したら、保存したことを見せる（ナンとの合意 2026-10-25。クリアの画面は閉じない）
  $("winSave").onclick = () => {
    if (winKey === null) return;
    const ok = commitWinMemo();
    const el = $("winSaved");
    el.textContent = ok ? WIN_SAVED_MESSAGES.saved : WIN_SAVED_MESSAGES.failed;
    el.hidden = false;
  };
  winMemo.addEventListener("input", () => {
    $("winSaved").hidden = true;
  });
  winHard.onclick = () => {
    if (winKey === null) return;
    commitWinMemo();
    updateNote(winKey, { hard: winHard.getAttribute("aria-pressed") !== "true" });
    winHard.setAttribute("aria-pressed", String(notes.get(winKey)?.hard === true));
    if (!recPanel.hidden && editingKey === null) renderList();
  };
  // 書く欄で決定（Enter）を押したら、欄から外してキーボードを閉じる（欄から外れると change で保存する）
  for (const el of [winMemo, recList])
    el.addEventListener("keydown", (e) => {
      const target = e.target as HTMLElement | null;
      if (e.key === "Enter" && target?.classList.contains("memoInput") === true) target.blur();
    });

  /** 記録の一覧の書く欄。開いていなければ null */
  function editorInput(): HTMLInputElement | null {
    return recList.querySelector<HTMLInputElement>("input.memoInput");
  }
  let editorShown = "";
  /** 記録の一覧の書く欄の文を保存する */
  function commitEditor(): void {
    const input = editorInput();
    if (editingKey === null || input === null || input.value === editorShown) return;
    updateNote(editingKey, { memo: input.value });
    editorShown = notes.get(editingKey)?.memo ?? "";
    input.value = editorShown;
  }
  /** 書きかけの備考を、全部保存する */
  function commitMemos(): void {
    commitWinMemo();
    commitEditor();
  }
  /** 記録の一覧の書く欄を、key の記録で開く（null なら閉じる） */
  function openEditor(key: string | null): void {
    commitEditor();
    editingKey = key;
    if (listStale) {
      listStale = false;
      renderHist();
    } else renderList();
    if (key !== null) editorInput()?.focus();
  }
  recList.addEventListener("click", (e) => {
    const btn = (e.target as Element | null)?.closest<HTMLButtonElement>("button");
    const key = btn?.dataset.k;
    if (btn === null || btn === undefined || key === undefined) return;
    if (btn.classList.contains("noteBtn")) openEditor(editingKey === key ? null : key);
    else if (btn.classList.contains("noteClose")) openEditor(null);
    else if (btn.classList.contains("hardBtn")) {
      commitEditor();
      syncFromStore();
      updateNote(key, { hard: notes.get(key)?.hard !== true });
      renderList();
    }
  });
  recList.addEventListener("change", (e) => {
    if ((e.target as Element | null)?.classList.contains("memoInput") === true) commitEditor();
  });

  // ---------- 記録 ----------
  let listLimit = LIST_PAGE;
  for (const n of SIZES)
    for (const d of LEVELS) {
      const o = doc.createElement("option");
      o.value = `${n}-${d}`;
      o.textContent = `${n}×${n} ${LEVEL_NAMES[d] ?? ""}`;
      recFilter.append(o);
    }
  function listFilter(): Category | null {
    if (recFilter.value === "all") return null;
    const [n = 0, d = 0] = recFilter.value.split("-").map(Number);
    return { n, d };
  }
  function renderHist(): void {
    const summary = summarize(records, boards);
    const curK = `${Number(sizeSel.value)}-${Number(diffSel.value)}`;
    if (summary.length === 0) {
      $("recSummary").innerHTML =
        '<p class="empty">まだ記録がありません。1問クリアするとここに出ます。</p>';
      $("recList").innerHTML = "";
      $("recMore").hidden = true;
      return;
    }
    let t =
      "<table><thead><tr><th>盤面・難しさ</th><th>回数</th><th>平均</th><th>ベスト</th><th>前回</th><th>平均ヒント</th></tr></thead><tbody>";
    for (const g of summary) {
      t += `<tr class="${`${g.n}-${g.d}` === curK ? "cur" : ""}"><td>${g.n}×${g.n} ${LEVEL_NAMES[g.d] ?? ""}</td><td>${g.count}</td><td>${fmt(g.avg)}</td><td>${fmt(g.best)}</td><td>${fmt(g.last)}</td><td>${g.avgHints.toFixed(1)}</td></tr>`;
    }
    $("recSummary").innerHTML = `${t}</tbody></table>`;
    renderList();
  }
  // 記録の一覧は、スマホの幅（360px ほど）でも「遊ぶ」まで見えるよう、セルを 2 段にして列を減らす
  /**
   * 盤面のセル（大きさ・難しさと、下の段に盤面 ID と何回目か。盤面ごとの並びでは「難」も）。
   * もらった盤面には 🎁 を付ける（ナンとの合意 2026-10-25。送ってくれた人のタイムは、詳しい情報に出す）。
   * open は、押すと詳しい情報を開く単位（detailKey）。盤面の形が無い記録は null で、押せない。
   * 鍵は数と | と base64url の文字だけなので、属性にそのまま書ける
   */
  function boardCell(
    n: number,
    d: number,
    id: string | null,
    nth: number,
    hard: boolean,
    gift: boolean,
    open: string | null,
  ): string {
    const times = nth > 1 ? `<span class="nth">${nth}回目</span>` : "";
    const mark = hard ? '<span class="hard">難</span>' : "";
    const present = gift ? '<span class="gift" role="img" aria-label="もらった盤面">🎁</span>' : "";
    const expanded = open !== null && detailKey === open;
    const fold =
      open === null ? "" : `<span class="fold" aria-hidden="true">${expanded ? "▴" : "▾"}</span>`;
    const label = `${n}×${n} ${LEVEL_NAMES[d] ?? ""}<span class="sub"><span class="bid">${id ?? "—"}</span>${fold}${times}${mark}${present}</span>`;
    return open === null
      ? `<td class="board">${label}</td>`
      : `<td class="board"><button type="button" class="boardBtn" data-open="${open}" aria-expanded="${expanded}">${label}</button></td>`;
  }
  /** 前回との差（速ければ緑の −、遅ければ赤の +） */
  function diffText(df: number): string {
    if (df < 0) return `<span class="faster">−${fmt(-df)}</span>`;
    return df > 0 ? `<span class="slower">+${fmt(df)}</span>` : "±0:00";
  }
  /**
   * 盤面の詳しい情報の行（ナンとの合意 2026-10-25）。その盤面の記録を 1 回目から順に出す。
   * me は、新しい順で押した行の記録の鍵（太字にする）。備考の文は、表を作ったあとで入れる（fillNotes）
   */
  function detailRow(n: number, d: number, code: string, me: string | null, cols: number): string {
    let t = '<table class="plays"><tbody>';
    for (const { record: r, nth, diff } of boardPlays(records, boards, n, d, code)) {
      const k = recordKey(r);
      const note = notes.get(k);
      const dt = new Date(r.at);
      const ds = `${dt.getFullYear()}/${dt.getMonth() + 1}/${dt.getDate()}<span class="sub">${dt.getHours()}:${String(dt.getMinutes()).padStart(2, "0")}</span>`;
      const df = diff === null ? "" : `<span class="sub df">${diffText(diff)}</span>`;
      const ax = note?.autoX === true ? '<span class="sub">自動×</span>' : "";
      t += `<tr class="${k === me ? "play me" : "play"}"><td>${nth}回目</td><td>${ds}</td><td>${fmt(r.t)}${df}</td><td>ヒント ${r.h}${ax}</td></tr>`;
      const gift = receivedBoards.get(k);
      if (gift !== undefined) {
        // 文は数から作るので、HTML に混ぜてよい
        const from = gift.sender === null ? "" : `（送ってくれた人 ${scoreLabel(gift.sender)}）`;
        t += `<tr class="dgift"><td></td><td colspan="3">🎁 もらった盤面${from}</td></tr>`;
      }
      if (hasRemark(note))
        t += `<tr class="dnote"><td></td><td colspan="3" class="remark" data-k="${k}"></td></tr>`;
    }
    t +=
      '</tbody></table><div class="detailBtns"><button type="button" class="detailClose">閉じる</button></div>';
    return `<tr class="detailRow"><td colspan="${cols}"><div class="detail">${t}</div></td></tr>`;
  }
  /**
   * 新しい順の 1 行のあとに足す行。✎ で開いた記録には書く欄、備考のある記録には備考の行。
   * 文と欄の値は、表を作ったあとで入れる（fillNotes）。鍵は数と | だけなので、属性にそのまま書ける
   */
  function noteRow(key: string, note: RecordNote | undefined): string {
    if (editingKey === key)
      return `<tr class="noteEdit"><td></td><td colspan="5"><div class="noteEditor"><button type="button" class="hardBtn" data-k="${key}" aria-pressed="${note?.hard === true}">難</button><input type="text" class="memoInput" data-k="${key}" maxlength="30" placeholder="ひと言（30 文字まで）" aria-label="備考（ひと言）" autocomplete="off" enterkeyhint="done"><button type="button" class="noteClose" data-k="${key}">閉じる</button></div></td></tr>`;
    return hasRemark(note)
      ? `<tr class="noteRow"><td></td><td colspan="5" class="remark" data-k="${key}"></td></tr>`
      : "";
  }
  /** 表を作ったあとで、備考の行に「難」と文を、書く欄に今の文を入れる */
  function fillNotes(): void {
    for (const el of recList.querySelectorAll<HTMLElement>("td.remark")) {
      const note = notes.get(el.dataset.k ?? "");
      if (note !== undefined) appendRemark(el, note);
    }
    const input = editorInput();
    if (input === null) editingKey = null;
    else if (editingKey !== null) {
      editorShown = notes.get(editingKey)?.memo ?? "";
      input.value = editorShown;
    }
  }
  /**
   * 「遊ぶ」と「送る」のセル。1 件を 2 行に収めるよう、「遊」「送」の 1 文字にして横に並べる
   * （ナンとの合意 2026-10-25）。名前（読み上げ）は「遊ぶ」「送る」のまま。
   * t、h、x は、送るときに付けるタイムとヒントの回数と、自動×を使って解いたか。
   * 符号は base64url の文字だけなので、属性にそのまま書ける
   */
  function actsCell(
    n: number,
    d: number,
    code: string | null,
    t: number,
    h: number,
    x: boolean,
  ): string {
    return code === null
      ? "<td></td>"
      : `<td class="acts"><button type="button" class="play" aria-label="遊ぶ" data-n="${n}" data-d="${d}" data-b="${code}">遊</button><button type="button" class="send" aria-label="送る" data-n="${n}" data-d="${d}" data-b="${code}" data-t="${t}" data-h="${h}" data-x="${x ? 1 : 0}">送</button></td>`;
  }
  /**
   * 記録の一覧。新しい順は 1 回 1 行で、同じ盤面の前回（初めての盤面は、同じ盤面・難しさの前回）との比べを付け、
   * 一番上と年が変わるところに年の見出しの行を入れる。盤面ごとの並びは、ベストの下に小さく初回を出す。
   * 盤面の欄を押して開いた盤面には、行の下に詳しい情報を出す
   */
  function renderList(): void {
    const sort = recSort.value as ListSort;
    const filter = listFilter();
    let l: string;
    let more: boolean;
    let count: number;
    let detailShown = false;
    if (sort === "new") {
      const res = historyRows(records, boards, filter, listLimit);
      ({ more } = res);
      count = res.rows.length;
      l =
        '<table><thead><tr><th class="edit"></th><th>日時</th><th class="board">盤面</th><th>タイム<span class="sub">前回比</span></th><th>ヒント</th><th></th></tr></thead><tbody>';
      let year: number | null = null;
      for (const { record: h, code, id, nth, diff: df } of res.rows) {
        const k = recordKey(h);
        const note = notes.get(k);
        const dt = new Date(h.at);
        if (dt.getFullYear() !== year) {
          year = dt.getFullYear();
          l += `<tr class="yearRow"><th colspan="6">${year}年</th></tr>`;
        }
        const ds = `${dt.getMonth() + 1}/${dt.getDate()}<span class="sub">${dt.getHours()}:${String(dt.getMinutes()).padStart(2, "0")}</span>`;
        const c = df === null ? "—" : diffText(df);
        const ax = note?.autoX === true ? '<span class="sub">自動×</span>' : "";
        const open = code === null ? null : k;
        l += `<tr><td class="edit"><button type="button" class="noteBtn" data-k="${k}" aria-label="備考を書く" aria-expanded="${editingKey === k}">✎</button></td><td>${ds}</td>${boardCell(h.n, h.d, id, nth, false, receivedBoards.has(k), open)}<td>${fmt(h.t)}<span class="sub df">${c}</span></td><td>${h.h}${ax}</td>${actsCell(h.n, h.d, code, h.t, h.h, note?.autoX === true)}</tr>${noteRow(k, note)}`;
        if (code !== null && detailKey === open) {
          l += detailRow(h.n, h.d, code, k, 6);
          detailShown = true;
        }
      }
    } else {
      const res = boardRows(records, boards, filter, sort, listLimit, notes, receivedBoards);
      ({ more } = res);
      count = res.rows.length;
      l =
        '<table><thead><tr><th class="board">盤面</th><th>ベスト<span class="sub">初回</span></th><th>回数</th><th>最少<br>ヒント</th><th></th></tr></thead><tbody>';
      for (const g of res.rows) {
        const open = `${g.n}|${g.d}|${g.code}`;
        l += `<tr>${boardCell(g.n, g.d, g.id, 1, g.hard, g.received, open)}<td>${fmt(g.best)}<span class="sub">${fmt(g.first)}</span></td><td>${g.count}</td><td>${g.minHints}</td>${actsCell(g.n, g.d, g.code, g.first, g.firstHints, g.firstAutoX)}</tr>`;
        if (detailKey === open) {
          l += detailRow(g.n, g.d, g.code, null, 5);
          detailShown = true;
        }
      }
    }
    // 開いていた盤面が一覧から無くなったら（全部消した、など）、閉じたことにする
    if (!detailShown) detailKey = null;
    $("recList").innerHTML =
      count > 0
        ? `${l}</tbody></table>`
        : `<p class="empty">${sort === "new" ? "この盤面・難しさの記録は、まだありません。" : "もう一度遊べる盤面は、まだありません。"}</p>`;
    fillNotes();
    $("recMore").hidden = !more;
  }
  recSort.onchange = () => {
    commitEditor();
    editingKey = null;
    detailKey = null;
    listLimit = LIST_PAGE;
    renderList();
  };
  // 盤面の欄を押すと、その盤面の詳しい情報を開く。同じ盤面の欄か「閉じる」を押すと閉じる。開くのは 1 つだけ
  recList.addEventListener("click", (e) => {
    const btn = (e.target as Element | null)?.closest<HTMLButtonElement>(
      "button.boardBtn, button.detailClose",
    );
    if (btn === null || btn === undefined) return;
    const key = btn.classList.contains("boardBtn") ? (btn.dataset.open ?? null) : null;
    commitEditor();
    detailKey = key === detailKey ? null : key;
    renderList();
  });
  recFilter.onchange = recSort.onchange;
  $("recMore").onclick = () => {
    listLimit += LIST_PAGE;
    renderList();
  };

  // ---------- 記録の一覧から、同じ盤面をもう一度遊ぶ ----------
  let playArmed: { readonly key: string; readonly at: number } | null = null;
  function showPlayMessage(text: string | null): void {
    const el = $("recPlayMsg");
    el.textContent = text ?? "";
    el.hidden = text === null;
  }
  function disarmPlay(): void {
    playArmed = null;
    for (const b of $("recList").querySelectorAll<HTMLButtonElement>("button.play.armed")) {
      b.classList.remove("armed");
      b.setAttribute("aria-label", "遊ぶ");
    }
    showPlayMessage(null);
  }
  $("recList").addEventListener("click", (e) => {
    const btn = (e.target as Element | null)?.closest<HTMLButtonElement>("button.play");
    if (btn === null || btn === undefined) return;
    const n = Number(btn.dataset.n);
    const d = Number(btn.dataset.d);
    const code = btn.dataset.b ?? "";
    const key = `${n}|${d}|${code}`;
    // 遊んでいる途中（クリアしていない盤面に、猫か × を置いている）なら、もう一度押してから始める
    const busy = P !== null && !won && st.some((v) => v !== 0);
    const armed =
      playArmed !== null && playArmed.key === key && env.now() - playArmed.at <= PLAY_CONFIRM_MS;
    if (busy && !armed) {
      disarmPlay();
      const at = env.now();
      playArmed = { key, at };
      // 1 文字のボタンが広がって表が揺れないよう、文字は「遊」のまま、色と名前で示す
      btn.classList.add("armed");
      btn.setAttribute("aria-label", "もう一度押す");
      showPlayMessage(PLAY_MESSAGES.confirm);
      setTimeout(() => {
        if (playArmed?.at === at) disarmPlay();
      }, PLAY_CONFIRM_MS);
      return;
    }
    disarmPlay();
    const p = restorePuzzle(n, code);
    if (p === null) {
      showPlayMessage(PLAY_MESSAGES.broken);
      return;
    }
    replay(p, d);
  });
  // 記録の一覧の「送る」。新しい順はその回の、盤面ごとの並びは初回のタイムとヒントの回数と自動×を付ける（行に書いてある）
  $("recList").addEventListener("click", (e) => {
    const btn = (e.target as Element | null)?.closest<HTMLButtonElement>("button.send");
    if (btn === null || btn === undefined) return;
    disarmPlay();
    const { n, d, b, t, h, x } = btn.dataset;
    sendBoard(
      {
        n: Number(n),
        d: Number(d),
        code: b ?? "",
        sender: { time: Number(t), hints: Number(h), autoX: x === "1" },
      },
      showPlayMessage,
    );
  });
  function renderKeep(): void {
    $("recKeep").textContent = persistMessage(persistState);
  }
  function checkPersist(): void {
    track(
      requestPersist(env.persistApi).then((state) => {
        persistState = state;
        renderKeep();
      }),
    );
  }
  $("recBtn").onclick = () => {
    recPanel.hidden = !recPanel.hidden;
    commitEditor();
    editingKey = null;
    detailKey = null;
    listStale = false;
    if (!recPanel.hidden) {
      listLimit = LIST_PAGE;
      disarmPlay();
      $("recClearConfirm").hidden = true;
      renderHist();
      // 押したときにも頼み直す（Chrome は、操作の中で頼むと通しやすい）
      if (persistState !== "persisted") checkPersist();
      recPanel.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
  };
  $("recClose").onclick = () => {
    commitEditor();
    editingKey = null;
    detailKey = null;
    recPanel.hidden = true;
  };
  // 「記録を全部消す」は、間違って押して何年分もの記録を失わないよう、記録の画面の一番下に置き、
  // 押す → 注意の文と「本当に全部消す」 → ブラウザの確かめの窓、の 3 回で消す（ナンとの合意 2026-10-23）
  $("recClear").onclick = () => {
    $("recClearConfirm").hidden = false;
  };
  $("recClearNo").onclick = () => {
    $("recClearConfirm").hidden = true;
  };
  $("recClearYes").onclick = () => {
    const yes = env.confirm(CLEAR_CONFIRM_MESSAGE);
    $("recClearConfirm").hidden = true;
    if (!yes) return;
    // ほかのタブで増えた記録も含めて消す
    syncFromStore();
    const change = eraseChange({ solvedCount, records, boards }, env.now());
    records = [];
    boards = new Map();
    notes = new Map();
    receivedBoards = new Map();
    editingKey = null;
    detailKey = null;
    // 記録を先に消す（盤面の形や備考、もらった盤面の印だけが残っても害は無い）
    const ok =
      env.store.saveRecords(records) &&
      env.store.saveBoards(boards) &&
      env.store.saveNotes(notes) &&
      env.store.saveReceived(receivedBoards);
    markSaved(ok);
    logChange(change, ok);
    renderHist();
  };

  // ---------- 書き出しと読み込み（機種変更のとき） ----------
  function showImportMessage(text: string): void {
    const el = $("recImportMsg");
    el.textContent = text;
    el.hidden = false;
  }
  $("recExport").onclick = () => {
    commitMemos();
    syncFromStore();
    const now = new Date(env.now());
    env.download(
      exportFileName(now),
      exportText({ solvedCount, records, boards, notes, received: receivedBoards }, now),
    );
  };
  $("recImport").onclick = () => recFile.click();
  recFile.onchange = () => {
    const file = recFile.files?.[0];
    if (file === undefined) return;
    track(
      file.text().then(
        (text) => importText(text),
        () => importText(null),
      ),
    );
    recFile.value = "";
  };
  function importText(text: string | null): void {
    const data = text === null ? null : parseExport(text);
    if (text === null || data === null) {
      showImportMessage(IMPORT_MESSAGES.unreadable);
      return;
    }
    commitMemos();
    syncFromStore();
    const { data: merged, added } = importRecords(
      { solvedCount, records, boards, notes, received: receivedBoards },
      data,
    );
    const next = [...merged.records];
    const nextBoards = new Map(merged.boards);
    const nextNotes = new Map(merged.notes);
    const nextReceived = new Map(merged.received);
    // 盤面の形、備考、もらった盤面の印を先に保存する（記録の保存に失敗しても、それらが余るだけで害は無い）
    if (
      !env.store.saveBoards(nextBoards) ||
      !env.store.saveNotes(nextNotes) ||
      !env.store.saveReceived(nextReceived) ||
      !env.store.saveRecords(next)
    ) {
      showImportMessage(IMPORT_MESSAGES.saveFailed);
      return;
    }
    records = next;
    boards = nextBoards;
    notes = nextNotes;
    receivedBoards = nextReceived;
    solvedCount = merged.solvedCount;
    $("solved").textContent = String(solvedCount);
    // 上で保存に失敗したときは「そのまま」と知らせて終わるので、控えにも書かない
    logChange({ kind: "import", text }, save());
    renderHist();
    showImportMessage(added > 0 ? IMPORT_MESSAGES.added(added) : IMPORT_MESSAGES.noneAdded);
  }

  // ---------- ヒント ----------
  $("hintBtn").onclick = () => {
    if (P === null || won) return;
    const p = P;
    clearMarks();
    hints++;
    $("hintCount").textContent = String(hints);
    save();
    const hint = nextHint(p, st);
    if (hint === null) return;
    if (hint.kind === "wrong") {
      for (const i of hint.cells) cellEl(i)?.classList.add("wrong");
      say(`赤くゆれているマスが間違っています（${hint.cells.length}か所）。`);
      return;
    }
    if (hint.kind === "reveal") {
      cellEl(hint.cell)?.classList.add("target");
      say("ここに猫がいます。");
      pendingStep = { cells: [hint.cell], to: 2 };
      applyBtn.textContent = "猫を置く";
      applyBtn.hidden = false;
      return;
    }
    const step = hint.step;
    for (const i of step.focus) cellEl(i)?.classList.add("focus");
    for (const i of step.cells) cellEl(i)?.classList.add("target");
    say(step.msg);
    pendingStep = step;
    applyBtn.textContent = step.to === 2 ? "猫を置く" : "この×を付ける";
    applyBtn.hidden = false;
  };
  applyBtn.onclick = () => {
    if (pendingStep === null || P === null) return;
    const step = pendingStep;
    const b = st.slice();
    const pop = new Set<number>();
    for (const i of step.cells) {
      st[i] = step.to;
      if (step.to === 2) {
        pop.add(i);
        autoXAround(P, i);
      }
    }
    pushUndo(b);
    clearMarks();
    render(pop);
    save();
  };

  doc.addEventListener(
    "keydown",
    (e) => {
      const target = e.target as HTMLElement | null;
      // 選ぶ欄と、文字を打つ欄（備考）の上では、盤面のキー操作にしない
      if (target?.tagName === "SELECT" || target?.tagName === "TEXTAREA") return;
      if (target?.tagName === "INPUT" && (target as HTMLInputElement).type === "text") return;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === "z") {
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else doUndo();
      } else if ((e.ctrlKey || e.metaKey) && k === "y") {
        e.preventDefault();
        doRedo();
      } else if (!e.ctrlKey && !e.metaKey && k === "n") newPuzzle();
      else if (!e.ctrlKey && !e.metaKey && k === "h") $("hintBtn").click();
    },
    listen,
  );

  // ---------- 起動 ----------
  $("trialNote").hidden = !env.trial;
  showTimes(undefined);
  $("restoredNote").textContent = opening.restored > 0 ? restoredMessage(opening.restored) : "";
  $("restoredNote").hidden = opening.restored === 0;
  const saved = env.store.loadGame();
  if (saved !== null) {
    autoX.checked = saved.autoX;
    if (saved.size !== null) sizeSel.value = String(saved.size);
    if (saved.diff !== null) diffSel.value = String(saved.diff);
    solvedCount = saved.solvedCount;
  }
  $("recUnreadable").hidden = !env.store.unreadableFound;
  if (saved?.playing) {
    st = saved.playing.st;
    elapsed = saved.playing.elapsed;
    hints = saved.playing.hints;
    autoXUsed = saved.playing.autoXUsed;
    received = saved.playing.received;
    setPuzzle(saved.playing.puzzle, saved.playing.puzzle.diff, true);
  } else newPuzzle();
  // 送られてきた盤面のリンクで開いたら、遊びかけの盤面の上に案内を出す
  openLink(env.takeLink());
  env.onLinkChange(() => openLink(env.takeLink()), stopped.signal);
  renderKeep();
  checkPersist();
  env.onStorageChange(() => {
    syncFromStore();
    if (recPanel.hidden) return;
    // 書く欄を開いているあいだは、作り直さない（書きかけの文とキーボードを消さないため）。閉じたら作り直す
    if (editingKey !== null) listStale = true;
    else renderHist();
  }, stopped.signal);

  return {
    async whenIdle() {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
    stop() {
      stopped.abort();
      clearInterval(timer);
    },
  };
}
