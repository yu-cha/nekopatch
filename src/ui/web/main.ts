// Web 版の画面の入口。ロジックは ../../core/index.ts からだけ使う（~/git/knowledge/decisions の 902a）。
// `vite build --mode trial` で作ると、確かめ用のページになる（本物の記録には書かない。save-store.ts）。

// 文字の形。Google Fonts と同じ字体を、このサイトのファイルとして配る（判断 fa92）
import "@fontsource/mochiy-pop-one/400.css";
import "@fontsource/zen-maru-gothic/500.css";
import "@fontsource/zen-maru-gothic/700.css";
import "./style.css";
import { createBrowserEnv } from "./browser-env.ts";
import { launch } from "./launch.ts";
import { registerOffline } from "./offline/register.ts";

void launch(document, createBrowserEnv(window, import.meta.env.MODE === "trial"));
registerOffline(window);
