// Service Worker の入口。ブラウザの知らせを手順（worker-steps.ts）につなぐだけ。
// ビルドの最後に、取っておく一覧を埋め込んで sw.js にする（scripts/offline-build.ts）。
import { createOffline, type OfflineBuild } from "./worker-steps.ts";

declare const self: ServiceWorkerGlobalScope;
declare const __OFFLINE_BUILD__: OfflineBuild;

const offline = createOffline(__OFFLINE_BUILD__, self.registration.scope, {
  caches: self.caches,
  fetch: (request) => self.fetch(request),
  wait: (ms) => new Promise((resolve) => self.setTimeout(resolve, ms)),
});

self.addEventListener("install", (event) => {
  // 全部そろったら、前の版のタブが閉じるのを待たずに入れ替わる
  event.waitUntil(offline.store().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(offline.dropOld().then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const response = offline.respond(event.request, (work) => event.waitUntil(work));
  if (response !== null) event.respondWith(response);
});
