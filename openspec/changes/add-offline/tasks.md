# Tasks

## 1. 文字の形

- [ ] 1.1 字体の部品を入れ、`fonts.css` で読み込み、Google Fonts と、CSP の Google の許可を外す
- [ ] 1.2 ビルドで woff（古い形式）を除き、使用条件の文を `licenses/` に出す

## 2. 取り置きの仕組み

- [ ] 2.1 `worker-steps.ts` とテスト（`offline` の版・混ざらないことのシナリオ）
- [ ] 2.2 `sw.ts`、`register.ts`、`main.ts` からの登録
- [ ] 2.3 `scripts/offline-build.ts`（取っておく一覧、`sw.js`）とテスト

## 3. 文書

- [ ] 3.1 CLAUDE.md に、取り置きの決まりと `just check-offline` を書く

## 4. 確かめ

- [ ] 4.1 `just check-offline`（VM の Chromium）: 通信なしで開く、版の切り替え、確かめ用と本物が混ざらない、記録が残る
- [ ] 4.2 今の本物と、画面の写しを比べ、文字の形が同じことを確かめる
- [ ] 4.3 `code-reviewer` と `test-reviewer` のレビューを受け、`review.md` に残す
- [ ] 4.4 `just check` が通ることを確かめる
- [ ] 4.5 確かめ用の版を置き、VM の Chromium で、置いたページが通信なしで開くことを確かめる
- [ ] 4.6 ナンがスマホで確かめて OK する（文字の形、機内モード）

## Workflow follow-up

- ナンの OK のあと: アーカイブ、`wt land`、配信用の worktree で `just deploy`、本物での確かめ、`~/git/knowledge/apps/nekopatch.md` と `やりたいことメモ.md` の直し。
