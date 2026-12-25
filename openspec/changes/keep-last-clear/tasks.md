# Tasks

## 1. 控え

- [x] 1.1 `src/core/change-log.ts`（やり直し、片付け、開いたときの手順、記録係）とテスト
- [x] 1.2 `save-store.ts` に、まとめて読む・書くと、入れ終えた印を足す
- [x] 1.3 `src/ui/web/change-log-store.ts`（IndexedDB）とテスト
- [x] 1.4 `app.ts` の 4 か所から控えに書き、`main.ts` で戻してから始める。戻した件数を出す
- [x] 1.5 仕様のシナリオのテスト（`app.test.ts`）

## 2. 本物のブラウザ

- [x] 2.1 `scripts/crash-check.ts` と `just check-crash`
- [x] 2.2 直す前と直した後のビルドで、クリアの直後に急に終わらせて比べる（2026-12-25。下の表）
- [x] 2.3 `just check-offline`（全部 OK）

どの行も、急に終わったあとに localStorage が本当に巻き戻っていたことを、ゲームを開く前に確かめた。

| VM の Chromium 155。6×6 を解いて SIGKILL | 直す前（`ea41b84`） | 直した後 |
|---|---|---|
| 1 問クリアし、0.3 秒後 | 1 件消え、途中の盤面 | 残る。新しい問題で始まる |
| 2 問続けてクリアし、0.5 秒後 | 2 件とも消え、途中の盤面 | 2 件とも残る |
| 1 問クリアし、3 秒後 | 1 件消え、途中の盤面 | （比べていない） |
| クリアして備考を書き、0.5 秒後 | （比べていない） | 備考も残る |
| 全部消して、0.5 秒後 | （比べていない） | 消えたまま |

## 3. 文書

- [x] 3.1 CLAUDE.md の「保存データ」に、控えと印の決まりを書く

## 4. 確かめ

- [x] 4.1 `code-reviewer` と `test-reviewer` のレビューを受け、`review.md` に残す
- [x] 4.2 `just check` が通ることを確かめる
- [x] 4.3 確かめ用の版を置く（2026-12-25、fc602c3 の内容を gh-pages の 06a3dba で配信。公開されたファイルは配信したものと同じ。`just check-offline` も 29 項目 OK）
- [ ] 4.4 ナンがスマホで確かめて OK する。手順は `nan-check.md`

## Workflow follow-up

- ナンの OK のあと: アーカイブ、`wt land`、配信用の worktree で `just deploy`、`~/git/knowledge/apps/nekopatch.md` の直し。
