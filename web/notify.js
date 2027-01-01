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

// A finished run whose reply waits for the owner.
const askLabels = ["任务已完成，等你回复", "Task completed, reply needed"];

// A run that ended because OMP was closed on the Mac.
const cutLabels = ["任务已中断", "Task interrupted"];

// A reply of Codex. It is read and answered in its own window on the computer, so these words and
// those below never send the owner to Pocket for them.
const codexLabels = {
  asks: ["Codex 写完了，等你回复", "Codex has finished, reply needed"],
  finished: ["Codex 写完了", "Codex has finished"],
  failed: ["Codex 失败了", "Codex failed"],
};

// What went wrong, and what to do about it.
const reasons = {
  login: ["模型登录失效，请到 Mac 上重新登录", "Model sign-in expired. Sign in again on your Mac"],
  quota: [
    "模型额度用完了，可以换一个已登录的模型",
    "Model quota used up. You can switch to another signed-in model",
  ],
  busy: [
    "模型服务繁忙，多次重试没成功，可以稍后再发一次",
    "The model service stayed busy after several retries. Try again later",
  ],
  network: ["Mac 连不上模型，请检查 Mac 的网络", "Your Mac cannot reach the model. Check its network"],
  context: [
    "对话太长，模型收不下，请压缩上下文或开新会话",
    "The conversation is too long for the model. Compact it or start a new session",
  ],
  other: [
    "OMP 没能完成这一轮，请打开 Pocket 查看",
    "OMP could not finish this turn. Open Pocket for details",
  ],
};
// The date is there only when it is not today.
const clock = (at, en) =>
  new Date(at).toLocaleString(en ? "en-US" : "zh-CN", {
    ...(new Date(at).toDateString() === new Date().toDateString() ? {} : { month: "short", day: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

// Words for a device whose owner chose to see them. The Mac leaves `say` out
// for every other device and has already filtered it. Plain text only: a
// locale or a URL is never taken from the payload.
function details(kind, say, reply, cut, minutes, en, codex) {
  const t = (zh, english) => (en ? english : zh);
  const text = (v, max) =>
    typeof v === "string"
      ? Array.from(v.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").trim())
          .slice(0, max)
          .join("")
      : "";
  const count = (v, max = 1000) => (Number.isSafeInteger(v) && v > 0 && v < max ? v : 0);
  const line = text(say.line, 100),
    note = text(say.note, 100),
    ask = text(say.ask, 130),
    pick = text(say.pick, 48),
    tool = text(say.tool, 48),
    item = text(say.step?.text, 48),
    name = text(say.name, 30),
    left = count(say.left),
    still = count(say.still, 100000),
    asks = reply || !!ask;
  const step =
    count(say.step?.n) && count(say.step?.of)
      ? t("第 " + say.step.n + "/" + say.step.of + " 步", "Step " + say.step.n + "/" + say.step.of) +
        (item ? t("：", ": ") + item : "")
      : "";
  if (codex) {
    const [state, ...body] = {
      finished: asks
        ? [
            t("等你回复", "Reply needed"),
            ask,
            line,
            t("请在电脑上的 Codex 窗口里回复。", "Answer in the Codex window on your computer."),
          ]
        : [
            t("已完成", "Done"),
            line ||
              t("请到电脑上的 Codex 窗口里看结果。", "See the result in the Codex window on your computer."),
          ],
      failed: [
        t("失败", "Failed"),
        line ||
          t(
            "Codex 没能完成这一轮，请到电脑上的 Codex 窗口里看。",
            "Codex could not finish this turn. See the Codex window on your computer.",
          ),
      ],
    }[kind];
    return {
      title: [state, "Codex", name].filter(Boolean).join(" · "),
      body: body.filter(Boolean).join("\n"),
    };
  }
  const back = say.why === "quota" && Number.isSafeInteger(say.until) && say.until > Date.now();
  const why = back
    ? t(
        "模型额度用完了，约 " + clock(say.until) + " 恢复",
        "Model quota used up. Back around " + clock(say.until, true),
      )
    : t(...(Object.hasOwn(reasons, say.why) ? reasons[say.why] : reasons.other));
  const stopped = step && t("停在" + step, "Stopped at " + step.replace("Step", "step"));
  // The question itself may have had to stay on the Mac.
  const question = ask || t("打开 Pocket 看题目。", "Open Pocket to read it.");
  const [state, ...body] = {
    test: [
      t("通知已开启", "Notifications on"),
      t("以后会写明会话、步骤和结果。", "Alerts will name the session, the step and the result."),
    ],
    waiting: say.open
      ? [t("等你回复", "Reply needed"), question, ask && pick && t("OMP 推荐：", "OMP suggests: ") + pick]
      : tool
        ? [
            t("等你批准", "Approval needed"),
            // The reason is OMP's own sentence. Nobody has compared it with the command.
            t("想运行 ", "Wants to run ") +
              tool +
              t("。", ".") +
              (line ? t("OMP 说明：", " OMP says: ") + line : ""),
            t("请到 Mac 上核对命令后再批准。", "Check the command on your Mac before approving."),
          ]
        : [t("等你处理", "Needs you"), t("请到 Mac 上处理。", "Continue on your Mac.")],
    progress: [
      minutes ? t("已运行 " + minutes + " 分钟", minutes + " min in") : t("进行中", "In progress"),
      step,
      still
        ? t("已 " + still + " 分钟没有新进展", "Nothing new for " + still + " min")
        : line || (step ? "" : t("还在运行。", "Still running.")),
    ],
    finished: [
      asks ? t("等你回复", "Reply needed") : t("已完成", "Done"),
      asks && question,
      line || (asks ? "" : t("打开 Pocket 查看结果。", "Open Pocket to see the result.")),
      left &&
        t(
          "后台还有 " + left + " 项在跑",
          left + " background task" + (left === 1 ? "" : "s") + " still running",
        ),
      note && t("补充：", "Also: ") + note,
    ],
    review: [t("等你验收", "Ready for review"), t("改稿回来了。", "The revision is back."), line],
    failed: [t("失败", "Failed"), why, stopped],
    stopped: cut
      ? [
          t("已中断", "Interrupted"),
          t("OMP 在这一轮中途关闭了。", "OMP closed in the middle of this turn."),
          stopped,
        ]
      : [t("已停止", "Stopped"), stopped || t("这一轮已停止。", "This turn was stopped.")],
  }[kind] || [t("任务有更新", "Task updated")];
  return { title: name ? state + " · " + name : state, body: body.filter(Boolean).join("\n") };
}

// Read the browser preference at delivery time, even when Pocket is closed.
// If storage is unavailable, fall back to the browser language without
// delaying the alert.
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
// iOS ignores the tag: each push adds a notification and rings again. Find what
// this session already shows, without ever holding up the new alert for long.
const shownFor = (tag) =>
  Promise.race([
    Promise.resolve(self.registration.getNotifications?.({ tag }) ?? []).catch(() => []),
    new Promise((resolve) => setTimeout(resolve, 600, [])),
  ]);
self.addEventListener("push", (event) => {
  let data;
  try {
    data = event.data.json();
  } catch {}
  const kind = data && Object.hasOwn(labels, data.kind) ? data.kind : "update",
    asks = kind === "finished" && data.asks === true,
    cut = kind === "stopped" && data.cut === true,
    codex = data?.from === "codex" && Object.hasOwn(codexLabels, kind);
  const room = roomId(data?.room),
    tag = "pocket-" + (room || "test"),
    at = Number.isSafeInteger(data?.at) ? data.at : Date.now(),
    minutes = Number.isSafeInteger(data?.minutes) && data.minutes > 0 ? data.minutes : 0;
  event.waitUntil(
    Promise.all([useEnglish(), shownFor(tag)]).then(([en, shown]) => {
      let title = "OMP Pocket",
        body = en ? englishLabels[kind] || "Task updated" : labels[kind] || "任务有更新",
        rest = " · ";
      if (asks || cut) body = (cut ? cutLabels : askLabels)[en ? 1 : 0];
      if (codex) body = codexLabels[asks ? "asks" : kind][en ? 1 : 0];
      if (kind === "progress" && minutes)
        body += en ? " · " + minutes + " min elapsed" : " · 已运行 " + minutes + " 分钟";
      if (data?.say && typeof data.say === "object") {
        ({ title, body } = details(kind, data.say, asks, cut, minutes, en, codex));
        rest = "\n";
      }
      const parts = [];
      // iOS shows when a push arrived, never when it happened.
      if (Date.now() - at > 600_000) parts.push(clock(at, en));
      if (Number.isSafeInteger(data?.more) && data.more > 0)
        parts.push(en ? data.more + " more to see" : "另有 " + data.more + " 条没看");
      if (parts.length) body += rest + parts.join(" · ");
      // Held up on its way, this one is older than what is here. Every push has to show
      // something, so the newer one is shown again. One from the future comes from a Mac
      // whose clock was wrong.
      const newer = shown.find((n) => n.data?.at > at && n.data.at <= Date.now());
      // The same event again, after an answer got lost on its way to the Mac.
      const again = shown.some((n) => n.data?.at === at && n.data.kind === kind);
      // OMP only added to a result, or a Codex session went on by itself. That rings unless the
      // owner has seen the result before it: in the app, which the Mac knows, or in the alert that
      // is still here.
      const main = Number.isSafeInteger(data?.main) ? data.main : undefined,
        added = data?.quiet === true || (!!main && shown.some((n) => (n.data?.main ?? n.data?.at) === main)),
        silent = !!newer || kind === "progress" || again || added;
      // Close first: in Chrome the new notification takes over the identity of the old one.
      for (const old of shown) old.close();
      return self.registration.showNotification(newer?.title ?? title, {
        body: newer?.body ?? body,
        tag,
        data: newer?.data ?? { room: roomId(data?.target) || room, at, main, kind },
        timestamp: newer?.data.at ?? at,
        // Chrome replaces the same tag without a sound unless told otherwise.
        renotify: !silent,
        ...(silent ? { silent } : {}),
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
