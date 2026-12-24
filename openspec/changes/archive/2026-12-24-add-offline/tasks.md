# Tasks

## 1. 文字の形

- [x] 1.1 字体の部品を入れ、`main.ts` から読み込み、Google Fonts と、CSP の Google の許可を外す
- [x] 1.2 ビルドで woff（古い形式）を除き、使用条件の文を `licenses/` に出す

## 2. 取り置きの仕組み

- [x] 2.1 `worker-steps.ts` とテスト（`offline` の版・混ざらないことのシナリオ）
- [x] 2.2 `sw.ts`、`register.ts`、`main.ts` からの登録
- [x] 2.3 `scripts/offline-build.ts`（取っておく一覧、`sw.js`）とテスト
- [x] 2.4 `scripts/deploy.ts` に、送ったあと、公開されたファイルがそろっているかの確かめを足す

## 3. 文書

- [x] 3.1 CLAUDE.md に、取り置きの決まり（値の範囲を広げるときの順番も）と `just check-offline` を書く

## 4. 確かめ

- [x] 4.1 `just check-offline`（VM の Chromium）: 通信なしで開く、版の切り替え、確かめ用と本物が混ざらない、記録が残る（28 項目すべて OK。仕組みをわざと壊した写しでは NG が出ることも見た）
- [x] 4.2 今の本物と、画面の写しを比べ、文字の形が同じことを確かめる（画面の全部の字と珍しい漢字を 3 つの字体で並べた写しが、1 点も違わなかった）
- [x] 4.3 `code-reviewer` と `test-reviewer` のレビューを受け、`review.md` に残す
- [x] 4.4 `just check` が通ることを確かめる
- [x] 4.5 確かめ用の版を置き（送ったあとの確かめが通り）、VM の Chromium で、置いたページが通信なしで開くことを確かめる（2026-12-24 02:01。配信 478d6a6、元は c4f6049。本物のファイルは変わっていない。取り置きは、VM で開いてから 15 秒ほどで済んだ）
- [x] 4.6 ナンがスマホで確かめて OK する（文字の形、機内モード）。手順は `nan-check.md`（2026-12-24 11:19、ナン「OK」）

## Workflow follow-up

- ナンの OK のあと: アーカイブ、`wt land`、配信用の worktree で `just deploy`、本物での確かめ、`~/git/knowledge/apps/nekopatch.md`（11×11 の「戻すときの注意」に、取り置きで前の版が開くことも足す）と `やりたいことメモ.md` の直し。
