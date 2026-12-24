// 本物のブラウザでの確かめ（offline-check.ts、crash-check.ts）で使う、GitHub Pages の代わりのサーバー。
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

/** GitHub Pages の代わり。mode で、普通・返事をしない・壊れている、を切り替える */
export class Site {
  readonly root: string;
  mode: "normal" | "silent" | "broken" = "normal";
  /** ここに入れた場所は 404 にする */
  readonly missing = new Set<string>();
  /** 頼まれた場所。仕組みが取り置きを試したかを見るのに使う */
  readonly requested = new Set<string>();
  port = 0;
  private server: Server | null = null;

  constructor(root: string) {
    this.root = root;
  }

  async up(): Promise<void> {
    const server = createServer((req, res) => {
      this.requested.add(new URL(req.url ?? "/", "http://x").pathname);
      if (this.mode === "silent") return;
      if (this.mode === "broken") return void res.writeHead(503).end("broken");
      const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
      const file = join(this.root, path.endsWith("/") ? `${path}index.html` : path);
      if (this.missing.has(path) || !existsSync(file)) return void res.writeHead(404).end("404");
      const body = readFileSync(file);
      const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
      const headers = {
        "content-type": TYPES[extname(file)] ?? "application/octet-stream",
        "cache-control": "max-age=600",
        etag,
        vary: "Accept-Encoding",
      };
      if (req.headers["if-none-match"] === etag) return void res.writeHead(304, headers).end();
      res.writeHead(200, headers).end(body);
    });
    await new Promise<void>((done) => server.listen(this.port, "127.0.0.1", done));
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
  }

  /** 通信なし。つながっているものも切る */
  async down(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (server === null) return;
    const closed = new Promise<void>((done) => server.close(() => done()));
    server.closeAllConnections();
    await closed;
  }

  url(path: string): string {
    return `http://127.0.0.1:${this.port}${path}`;
  }
}
