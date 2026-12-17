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
const roomId = (s) => (typeof s === "string" && /^[a-f0-9-]{36}$/.test(s) ? s : "");
self.addEventListener("push", (event) => {
  let data;
  try {
    data = event.data.json();
  } catch {}
  const kind = data && Object.hasOwn(labels, data.kind) ? data.kind : "update";
  const room = roomId(data?.room);
  const time =
    kind === "progress" && Number.isSafeInteger(data?.minutes) && data.minutes > 0
      ? " · 已运行 " + data.minutes + " 分钟"
      : "";
  event.waitUntil(
    self.registration.showNotification("OMP Pocket", {
      body: (labels[kind] || "任务有更新") + time,
      tag: "pocket-" + (room || "test"),
      data: { room: roomId(data?.target) || room },
      timestamp: typeof data?.at === "number" ? data.at : Date.now(),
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
