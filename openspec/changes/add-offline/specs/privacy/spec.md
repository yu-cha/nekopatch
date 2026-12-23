# privacy Specification Delta

## MODIFIED Requirements

### Requirement: 記録をネットに送らない

ゲームのページは、ページの決まり（CSP。ページが何を読み込み、どこと通信してよいかをブラウザに伝える設定）で、通信（fetch など）とフォームの送信を禁止しなければならない（MUST）。読み込んでよいのは、このサイトのファイルだけにする。文字の形も、よそのサイトから読み込まない。

#### Scenario: ページの決まりで通信を禁止している

- **GIVEN** ゲームのページ（`index.html`）
- **WHEN** ページの決まり（CSP）を読む
- **THEN** `connect-src 'none'` と `form-action 'none'` が入っている
- **AND** スクリプトは `'self'`（このサイトのファイル）だけが許されている

#### Scenario: よそのサイトから何も読み込まない

- **GIVEN** 配信するファイルを作った
- **WHEN** ページの決まり（CSP）と、ページと見た目のファイルの読み込み先を調べる
- **THEN** 許されているのは `'self'` と `'none'` だけで、よそのサイトのアドレスから読み込むものが無い
