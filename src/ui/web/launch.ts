// 開いたときの順番: まだ記録に入っていない変化を控えから戻してから、ゲームを始める（判断 9fba）。
// 先に始めると、クリアした盤面が途中のまま出てしまう。控えに何が起きても、必ずゲームを始める。
import { restoreChanges } from "../../core/index.ts";
import { type App, type AppEnv, startApp } from "./app.ts";

export async function launch(doc: Document, env: AppEnv): Promise<App> {
  const start = env.now();
  const loading = doc.getElementById("loading");
  if (loading !== null) loading.hidden = false;
  const { available, count } = await restoreChanges(env.changeLog, env.store, start);
  if (loading !== null) loading.hidden = true;
  return startApp(doc, env, { restored: count, readMs: available ? env.now() - start : null });
}
