// Deliberately no fetch handler, no HTTP cache and no transcript storage.
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
const labels = {
  test: "通知已开启",
  waiting: "任务正在等待处理",
  progress: "任务仍在进行",
  finished: "任务已完成",
  review: "改稿已返回，待你验收",
  stopped: "任务已停止",
  failed: "任务遇到问题",
};
const englishLabels = {
  test: "Notifications enabled",
  waiting: "Task needs your attention",
  progress: "Task in progress",
  finished: "Task completed",
  review: "Revision ready for review",
  stopped: "Task stopped",
  failed: "Task failed",
};

// Read the browser preference at delivery time, even when Pocket is closed.
// Never take a locale, body or URL from the push payload. If storage is
// unavailable, fall back to the browser language without delaying the alert.
async function useEnglish() {
  let mode;
  if (self.indexedDB) {
    mode = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(undefined), 600);
      const finish = (value) => {
        clearTimeout(timer);
        resolve(value);
      };
      try {
        const open = self.indexedDB.open("omp-pocket-local");
        open.onupgradeneeded = () => open.transaction.abort();
        open.onerror = open.onblocked = () => finish();
        open.onsuccess = () => {
          const db = open.result;
          try {
            const req = db.transaction("keys", "readonly").objectStore("keys").get("pocket-language-v1");
            req.onerror = () => finish();
            req.onsuccess = () => finish(req.result);
          } catch {
            finish();
          } finally {
            db.close();
          }
        };
      } catch {
        finish();
      }
    });
  }
  if (mode === "en" || mode === "zh") return mode === "en";
  return !/^(zh|cmn|yue)(?:[-_]|$)/i.test(self.navigator?.language || "zh");
}
const roomId = (s) => (typeof s === "string" && /^[a-f0-9-]{36}$/.test(s) ? s : "");
self.addEventListener("push", (event) => {
  let data;
  try {
    data = event.data.json();
  } catch {}
  const kind = data && Object.hasOwn(labels, data.kind) ? data.kind : "update";
  const room = roomId(data?.room);
  event.waitUntil(
    useEnglish().then((en) => {
      const body = en ? englishLabels[kind] || "Task updated" : labels[kind] || "任务有更新";
      const time =
        kind === "progress" && Number.isSafeInteger(data?.minutes) && data.minutes > 0
          ? en
            ? " · " + data.minutes + " min elapsed"
            : " · 已运行 " + data.minutes + " 分钟"
          : "";
      return self.registration.showNotification("OMP Pocket", {
        body: body + time,
        tag: "pocket-" + (room || "test"),
        data: { room: roomId(data?.target) || room },
        timestamp: typeof data?.at === "number" ? data.at : Date.now(),
      });
    }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const room = roomId(event.notification.data?.room);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find(
        (w) => new URL(w.url).origin === self.location.origin && new URL(w.url).pathname === "/",
      );
      if (existing) {
        await existing.focus();
        existing.postMessage({ type: "pocket-task", room });
      } else await self.clients.openWindow("/#task=" + room);
    })(),
  );
});
