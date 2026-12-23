import { version as webVersion } from "../package.json";
import { testRoomLabel } from "./system-copy.ts";
import { localizedLabels, quantity, msg, uiLocale, uiLabel } from "./locale.ts";
import { createInbox } from "./inbox.ts";
import { $, el, glyph, hhmm, toast } from "./render.ts";
import type { Activity, Stage } from "../src/activity.ts";
import type { Room, Catalog } from "./ui.ts";
import { alerts } from "./alerts.ts";
import { downloads } from "./downloads.ts";
import { roomRef, displayTitle, type Ticket, type Diagnostics, type Organize } from "../src/shared.ts";

export type Peer = {
  id: string;
  control: boolean;
  epoch: number;
  writer: string;
  connected: number;
  push?: { mode: "off" | "all" | "important"; key: string; failed: boolean };
};
export type Auxiliary =
  | import("../src/material-types.ts").MaterialRequest
  | import("../src/assignment.ts").TeamRequest
  | { op: "intakeCount"; epoch: number }
  | { op: "shareCheck"; epoch: number }
  | { op: "board" }
  | { op: "work"; epoch: number }
  | { op: "recover"; kind: "restore" | "discard"; epoch: number; revision: string; room: string; id: string }
  | {
      op: "exchange";
      kind: "start" | "read" | "piece" | "remove" | "list";
      epoch: number;
      room: string;
      id?: string;
      data?: string;
      draft?: boolean;
      review?: boolean;
      size?: number;
      target?: string;
      offset?: number;
    }
  | { op: "ping" }
  | { op: "runLog"; room: string; epoch: number }
  | { op: "inbox"; epoch: number }
  | import("../src/reading.ts").LocationRequest
  | { op: "earlier"; room: string; before: string; epoch: number }
  | {
      op: "queueChange";
      room: string;
      epoch: number;
      revision: number;
      edit: import("../src/turns.ts").QueueEdit;
    }
  | { op: "windows"; epoch: number }
  | { op: "projects"; epoch: number }
  | { op: "projectCreate"; epoch: number; tx: string; name: string }
  | { op: "project"; epoch: number; id: string; title: string; tx: string }
  | { op: "question"; room: string; epoch: number; key: string }
  | { op: "answer"; room: string; epoch: number; key: string; choice: number | string }
  | { op: "health"; probe: boolean }
  | { op: "organize"; epoch: number; change: import("../src/shared.ts").Organize }
  | { op: "result"; id: string }
  | { op: "search"; query: string; cursor: string }
  | { op: "receipt"; room: string; tx: string }
  | { op: "resumeUpload"; room: string; ids: string[] }
  | { op: "files"; room: string }
  | { op: "download"; room: string; key: string; offset: number }
  | { op: "take"; epoch: number }
  | { op: "push"; mode: string; subscription: PushSubscriptionJSON | null }
  | { op: "pushTest" };
type Panel = "tasks" | "get" | "notify" | "health";
const labels: Record<Stage, string> = localizedLabels({
  started: "已开始",
  progress: "进行中",
  waiting: "等待处理",
  resumed: "已继续",
  finished: "已完成",
  stopped: "已停止",
  failed: "未完成",
});
function elapsed(ms: number) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return sec < 60 ? sec + "s" : Math.floor(sec / 60) + "m " + String(sec % 60).padStart(2, "0") + "s";
}
export function createCenter(o: {
  rooms: () => Room[];
  current: () => Room | undefined;
  catalog: () => Catalog;
  choose: (id: string) => void;
  answer: () => void;
  dismiss: () => void;
  send: (q: Auxiliary, signal?: AbortSignal) => Promise<any>;
  preview: (item: import("../src/transfer.ts").Delivery, ready?: File) => void;
  demo: boolean;
  manage: (change: Organize) => Promise<boolean>;
  result: (item: Ticket, fast: boolean) => Promise<boolean | void>;
  hasDraft: (room: Room) => boolean;
  demoStart: () => void;
  openProject: (id: string) => void;
  showQueue: () => void;
  online: () => boolean;
}) {
  const panel = $<HTMLDialogElement>("center"),
    content = $("centerContent"),
    result = $("centerResult"),
    taskList = $("jobList"),
    events = $("activityEvents"),
    claim = $<HTMLButtonElement>("claimControl");
  const peer = () => o.catalog().client;
  const allowed = () => peer()?.control !== false;
  const note = (text: string) => {
    result.textContent = text;
    result.hidden = !text;
  };
  const notification = alerts(peer, o.send, note);
  const files = downloads(
    o.current,
    () => !!peer()?.control && !o.demo,
    o.send,
    note,
    (item, ready) => {
      panel.close();
      o.preview(item, ready);
    },
  );
  let tab: Panel = "tasks",
    started = false,
    high = 0,
    signature = "",
    takeVersion = -1,
    clock = 0;
  const mark = (show: boolean) => {
    for (const id of ["dockTasks", "taskSide", "taskRecent", "taskInfo"])
      $(id).classList.toggle("attention", show);
  };
  function visit(id: string) {
    if (!o.rooms().some((r) => r.id === id)) return;
    panel.close();
    o.choose(id);
    const q = o.current()?.question;
    if (q && !q.sent && allowed()) o.answer();
  }
  function tick() {
    for (const item of Array.from(content.querySelectorAll<HTMLTimeElement>("time[data-began]")))
      item.textContent = elapsed(Date.now() - Number(item.dataset.began));
  }
  function showResult(t: Ticket, fast = false) {
    if (!allowed()) return note(msg("请先在这台设备上接手控制。"));
    const epoch = peer()?.epoch;
    panel.close();
    o.dismiss();
    const room = o.rooms().find((r) => roomRef(r) === t.ref && r.access === "control" && !r.waiting);
    if (fast && room && room.id !== o.current()?.id) o.choose(room.id);
    void o
      .result(t, fast)
      .then((shown) => {
        if (
          shown &&
          t.unread &&
          allowed() &&
          peer()?.epoch === epoch &&
          o.catalog().library?.completed.some((x) => x.id === t.id && x.unread)
        )
          void o.manage({ kind: "reviewTask", id: t.id, read: true });
      })
      .catch(() => toast(msg("任务结果暂时不可读，状态未变。")));
  }
  const inbox = createInbox({
    ...o,
    visible: () => panel.open && tab === "tasks",
    open: () => open(),
    visit,
    show: showResult,
    openQueue: (id) => {
      panel.close();
      o.dismiss();
      if (o.current()?.id !== id) o.choose(id);
      o.showQueue();
    },
    openProject: (id) => {
      panel.close();
      o.dismiss();
      o.openProject(id);
    },
    refresh: () => {
      signature = "";
      draw();
    },
  });
  const nameOf = (r: Room) => displayTitle(o.catalog().library?.marks[roomRef(r)], testRoomLabel(r));
  function past(filesOnly = false) {
    const box = $(filesOnly ? "recentFiles" : "pastJobs"),
      info = o.catalog(),
      lib = info.library;
    box.replaceChildren();
    if (!lib || !allowed()) return;
    if (lib.storageIssue) box.append(el("p", "file-note", msg("本机记录不可写。请在 Mac 检查数据目录。")));
    const results = lib.completed.filter((r) => !filesOnly || r.count);
    if (!results.length) return;
    box.append(el("h3", "", filesOnly ? msg("最近 7 天的成果") : msg("最近 7 天")));
    for (const t of results) {
      const key = t.ref.slice(2),
        current = o.rooms().find((r) => roomRef(r) === t.ref);
      const alias =
        (current ? testRoomLabel(current) : undefined) ??
        (t.ref.startsWith("m:")
          ? info.desktop?.find((r) => r.key === key)?.alias
          : info.archive?.find((r) => r.short === key)?.alias) ??
        msg("会话 ") + key;
      const label = displayTitle(lib.marks[t.ref], alias);
      const row = el("button", "jobEntry receipt-row");
      row.type = "button";
      row.dataset.kind = t.kind;
      row.dataset.ticket = t.id;
      const caption = el("span", "jobLabel");
      caption.append(
        el("strong", "", label),
        el(
          "small",
          "",
          [
            labels[t.kind],
            t.steps ? quantity(t.steps, " 步") : "",
            t.count ? quantity(t.count, " 份成果") : "",
            elapsed(t.at - t.start),
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      );
      const date = new Date(t.at);
      row.append(
        el("i", "jobDot"),
        caption,
        el(
          "time",
          "",
          date.toDateString() === new Date().toDateString()
            ? hhmm(t.at)
            : date.toLocaleDateString(uiLocale(), { month: "2-digit", day: "2-digit" }),
        ),
        glyph("right"),
      );
      row.onclick = () => showResult(t);
      box.append(row);
    }
  }
  let round = 0;
  function showKeep() {
    const b = $<HTMLButtonElement>("keepAwake");
    const lib = o.catalog().library;
    b.setAttribute("aria-checked", String(!!lib?.keepAwake));
    b.textContent = lib?.keepAwake ? msg("开") : msg("关");
    b.disabled = !allowed() || !lib || o.demo;
  }
  async function health(probe = false) {
    const id = ++round,
      lines = $("statusLines"),
      button = $<HTMLButtonElement>("probeSearch");
    button.hidden = true;
    button.textContent = "";
    const live = () => panel.open && tab === "health" && id === round && allowed();
    showKeep();
    if (!allowed()) {
      lines.textContent = msg("请先在这台设备上接手控制。");
      return;
    }
    if (o.demo) {
      lines.textContent = msg("离线演示不连接 Mac。");
      return;
    }
    lines.textContent = probe ? msg("正在测试只读检索…") : msg("正在检查 Mac 与 OMP…");
    try {
      const begin = performance.now();
      await o.send({ op: "ping" });
      const latency = Math.round(performance.now() - begin);
      if (!live()) return;
      const d: Diagnostics = await o.send({ op: "health", probe });
      if (!live()) return;
      lines.replaceChildren();
      const metric = (k: string, v: string, bad = false) => {
        const row = el("div", "health-line");
        row.append(el("span", "", k), el("b", bad ? "warning" : "", v));
        lines.append(row);
      };
      metric("Pocket · Web", webVersion);
      metric("Pocket · Host", d.version + msg(" · 已连接"));
      metric(msg("设备往返"), latency + " ms");
      metric(msg("原生 OMP"), d.omp || msg("未响应"), !d.omp);
      metric(msg("默认新建"), d.mode ? msg("Mac 原生") : msg("隔离工作区"));
      metric(msg("连接设备"), String(peer()?.connected ?? 1));
      metric(
        msg("防止空闲睡眠"),
        d.error === "power"
          ? msg("未能启用")
          : d.awake
            ? msg("生效中")
            : d.keepAwake
              ? msg("待命")
              : msg("关闭"),
        !!d.error,
      );
      if (d.skills !== undefined) {
        metric(msg("技能"), String(d.skills));
        if (d.sessionOnly) metric(msg("工具清单"), msg("仅会话命令，来源未标明"));
        if (d.commands.length) metric(msg("命令行"), d.commands.join(" · "));
        for (const [name, count] of d.services) metric(name, quantity(count, " 个工具"));
      } else metric(msg("工具清单"), msg("不可用"));
      button.hidden = !d.searchTitle;
      button.textContent = d.searchTitle ? msg("测试 ") + d.searchTitle + msg(" 语义检索") : "";
      if (probe && d.searchTitle) {
        const desc =
          d.probe === "ready"
            ? msg("语义命中")
            : d.probe === "keyword"
              ? msg("关键词降级")
              : d.probe === "unavailable"
                ? msg("连接失败")
                : msg("待核对");
        metric(d.searchTitle, desc, d.probe !== "ready");
        if (d.reason) lines.append(el("p", "file-note", uiLabel(d.reason)));
        if (d.probe === "keyword")
          lines.append(
            el("p", "file-note", msg("当前可查关键词，近义表达可能漏掉。可尝试项目原名或记录编号。")),
          );
      }
    } catch {
      if (live()) lines.textContent = msg("检查失败。请确认连接后重试。");
    }
  }
  $("keepAwake").onclick = async () => {
    if (await o.manage({ kind: "keepAwake", value: !o.catalog().library?.keepAwake })) {
      showKeep();
      void health();
    }
  };
  $("probeSearch").onclick = () => void health(true);
  $("healthInfo").onclick = () => open("health");
  function draw() {
    const activity = o.catalog().activity ?? [],
      list = o.rooms(),
      p = peer();
    const last = new Map<string, Activity>();
    for (const event of activity) if (!last.has(event.room)) last.set(event.room, event);
    const next = JSON.stringify([
      activity[0]?.seq,
      o.catalog().library?.completed.map((x) => [x.id, x.unread]),
      o.online(),
      o.catalog().library?.marks,
      list.map((r) => [
        r.id,
        r.alias,
        r.working,
        r.background,
        r.waiting,
        r.question?.id,
        r.question?.sent,
        r.progress?.steps,
        r.progress?.start,
        r.stopping,
        r.info?.executing,
        r.pending?.status,
        r.queue?.revision,
        r.access,
      ]),
      p?.epoch,
      p?.connected,
      o.current()?.id,
    ]);
    if (next === signature) return;
    signature = next;
    const held = content.scrollTop;
    const prev = Array.from(panel.querySelectorAll<HTMLButtonElement>("button[data-room]")).find(
      (n) => document.activeElement === n,
    )?.dataset.room;
    taskList.replaceChildren();
    events.replaceChildren();
    $("pastJobs").replaceChildren();
    $("taskControl").hidden = allowed() && (p?.connected ?? 0) < 2;
    claim.hidden = allowed();
    takeVersion = p?.epoch ?? -1;
    $("deviceOwner").textContent = allowed()
      ? msg("本机控制 · ") + (p?.connected ?? 1) + msg(" 台已连接")
      : (p?.writer ? p.writer + msg(" 正在控制") : msg("暂无控制设备")) + msg("，接手后其他设备仅查看。");
    if (inbox.present()) {
      tick();
      content.scrollTop = held;
      return;
    }
    past();
    const active = (r: Room) => r.working || r.waiting || r.stopping || r.pending;
    const priority = (r: Room) => (r.waiting ? 0 : active(r) ? 1 : last.has(r.id) ? 2 : 3);
    const sorted = [...list].sort(
      (a, b) => priority(a) - priority(b) || (last.get(b.id)?.at ?? 0) - (last.get(a.id)?.at ?? 0),
    );
    for (const r of sorted) {
      const job = last.get(r.id),
        live = active(r);
      const b = el("button", "jobEntry");
      b.type = "button";
      b.dataset.room = r.id;
      const end = job?.kind;
      b.dataset.kind = r.waiting ? "waiting" : live ? "live" : (end ?? "idle");
      b.setAttribute("aria-current", String(r.id === o.current()?.id));
      const title = el("span", "jobLabel");
      const state = r.waiting
        ? r.question && allowed()
          ? r.question.sent
            ? msg("等待 Mac 确认")
            : msg("可在手机回答")
          : msg("在 Mac 等待处理")
        : r.stopping
          ? msg("正在停止")
          : r.background
            ? msg("后台运行 · ") + quantity(r.background, " 项")
            : r.working
              ? r.tool
                ? msg("执行 ") + (r.info?.executing || msg("工具"))
                : msg("运行中")
              : r.queue?.paused
                ? msg("队列暂停")
                : r.pending
                  ? r.pending.status === "queued"
                    ? msg("排队中")
                    : msg("等待回执")
                  : end === "progress" || end === "resumed" || end === "started"
                    ? msg("整理结果")
                    : end
                      ? labels[end]
                      : msg("就绪");
      const source = r.lab
        ? "LAB"
        : r.access === "view"
          ? msg("只读")
          : r.info?.kind === "workspace"
            ? "YOLO"
            : msg("Mac");
      title.append(
        el("strong", "", nameOf(r)),
        el(
          "small",
          "",
          source +
            " · " +
            state +
            (r.queue?.items.length ? msg(" · 待发 ") + r.queue.items.length + msg(" 条") : "") +
            (live && r.progress?.steps ? " · " + quantity(r.progress.steps, " 次工具") : ""),
        ),
      );
      const time = el("time", "");
      if (live && (r.progress || job)) time.dataset.began = String(r.progress?.start ?? job!.start);
      else if (job) time.textContent = elapsed(job.at - job.start);
      else time.hidden = true;
      b.append(el("i", "jobDot"), title, time, glyph("right"));
      b.onclick = () => visit(r.id);
      taskList.append(b);
      if (prev === r.id) b.focus({ preventScroll: true });
    }
    if (!list.length && !o.catalog().library?.completed.length)
      taskList.append(el("p", "emptyNote", msg("还没有打开的会话。用 /new 新建，或从最近会话继续。")));
    const known = activity
      .filter(
        (e) =>
          list.some((r) => r.id === e.room) &&
          !o.catalog().library?.completed.some((t) => t.room === e.room && t.start === e.start),
      )
      .slice(0, 12);
    if (known.length) {
      events.append(el("h3", "", msg("最近动态")));
      for (const e of known) {
        const r = list.find((r) => r.id === e.room)!;
        const row = el("button", "jobEvent");
        row.type = "button";
        row.onclick = () => visit(e.room);
        const text =
          e.steps > 0 && e.kind === "progress"
            ? msg("已执行 ") + quantity(e.steps, " 次工具")
            : labels[e.kind];
        row.append(el("time", "", hhmm(e.at)), el("span", "", nameOf(r)), el("small", "", text));
        row.dataset.kind = e.kind;
        events.append(row);
      }
    }
    tick();
    content.scrollTop = held;
  }
  function select(next: Panel) {
    if (tab === "get") files.clear();
    if (tab === "tasks" && next !== "tasks") inbox.leave();
    tab = next;
    note("");
    content.scrollTop = 0;
    for (const b of Array.from(panel.querySelectorAll<HTMLButtonElement>("[data-panel]"))) {
      const name = b.dataset.panel!;
      b.setAttribute("aria-pressed", String(name === tab));
      $(name + "View").hidden = name !== tab;
    }
    $("centerRefresh").hidden =
      !(next === "health" || (next === "get" && o.current())) || !allowed() || o.demo;
    $("centerRefresh").setAttribute("aria-label", next === "health" ? msg("重新检查") : msg("刷新文件"));
    if (tab === "health") void health();
    if (tab === "tasks") {
      inbox.enter();
      signature = "";
      draw();
    }
    if (tab === "get") {
      past(true);
      void files.list();
    }
    if (tab === "notify") notification.paint();
  }
  function open(which: Panel = "tasks") {
    o.dismiss();
    if (!panel.open) {
      panel.showModal();
      window.clearInterval(clock);
      clock = window.setInterval(tick, 1000);
    }
    select(which);
  }
  function sync() {
    const supported = !!peer() || o.demo;
    $("healthInfo").hidden = !supported;
    if (panel.open && tab === "health") {
      showKeep();
      if (!allowed()) {
        $("statusLines").textContent = msg("请先在这台设备上接手控制。");
        $("probeSearch").hidden = true;
        $("probeSearch").textContent = "";
      }
    }
    for (const id of ["dockTasks", "taskSide", "taskInfo", "taskRecent"]) $(id).hidden = !supported;
    $("getInfo").hidden = !peer() || !allowed() || o.current()?.access !== "control" || !!o.current()?.lab;
    $("observing").hidden = allowed();
    $("observerName").textContent = allowed()
      ? ""
      : peer()?.writer
        ? msg("同步查看 · ") + peer()?.writer + msg(" 控制")
        : msg("同步查看");
    $("saveDrafts").hidden = !peer();
    const latest = o.catalog().activity?.[0];
    if (started && latest && latest.seq > high && Date.now() - latest.at < 18000) {
      const r = o.rooms().find((r) => r.id === latest.room);
      const here = r && o.current()?.id === r.id;
      const answering =
        here &&
        (latest.kind === "waiting" || latest.kind === "resumed") &&
        (!!r.question || $("questionDialog").hasAttribute("open"));
      if (r && latest.kind !== "started" && !answering && !document.hidden && !panel.open) {
        const inTeam = !$("station").hidden && $("station").dataset.tab === "team";
        const whom = !inTeam && o.current()?.id === r.id ? "" : nameOf(r) + " · ";
        const detail = latest.kind === "progress" ? " · " + elapsed(latest.at - latest.start) : "";
        const review = latest.kind === "finished" && o.catalog().library?.reviewScopes?.[latest.room]?.ready;
        toast(whom + (review ? msg("改稿已返回，可在任务中验收") : labels[latest.kind]) + detail);
      }
      if (!panel.open && latest.kind !== "started") mark(true);
    }
    inbox.sync();
    if (supported) {
      high = latest?.seq ?? 0;
      started = true;
    }
    if (panel.open) {
      if (tab === "tasks") draw();
      if (tab === "notify") notification.paint();
      if (tab === "get") {
        files.watch();
        if (!allowed()) $("recentFiles").replaceChildren();
      }
    }
  }
  claim.onclick = async () => {
    if (allowed() || claim.disabled || takeVersion < 0) return;
    claim.disabled = true;
    try {
      await o.send({ op: "take", epoch: takeVersion });
      note(msg("已接手，可以在这台设备操作。"));
    } catch (e) {
      note(
        e instanceof Error && e.message === "busy"
          ? msg("其他设备正在提交或上传，稍后再试。")
          : msg("控制状态已更新，请核对后再试。"),
      );
    } finally {
      claim.disabled = false;
    }
  };
  for (const name of ["dockTasks", "taskSide", "taskInfo", "taskRecent", "takeHere"])
    $(name).onclick = () => open();
  $("getInfo").onclick = () => open("get");
  $("centerClose").onclick = () => panel.close();
  $("centerRefresh").onclick = () => (tab === "health" ? void health() : void files.list());
  for (const b of Array.from(panel.querySelectorAll<HTMLButtonElement>("[data-panel]")))
    b.onclick = () => select(b.dataset.panel as Panel);
  panel.onclose = () => {
    if (panel.open) return;
    inbox.leave();
    window.clearInterval(clock);
    files.clear();
    note("");
  };
  panel.addEventListener("click", (e) => {
    if (e.target === panel) {
      const r = panel.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        panel.close();
    }
  });
  return {
    sync,
    open,
    allowed,
    link(id: string, fast = false) {
      const saved = id && o.catalog().library?.completed.find((t) => t.id === id);
      if (saved && allowed()) return showResult(saved, fast);
      if (id && o.rooms().some((r) => r.id === id)) {
        o.dismiss();
        visit(id);
      } else open();
    },
    reset() {
      if (panel.open) panel.close();
      inbox.reset();
      started = false;
      high = 0;
      signature = "";
      taskList.replaceChildren();
      events.replaceChildren();
      $("recentFiles").replaceChildren();
      $("pastJobs").replaceChildren();
      $("statusLines").replaceChildren();
      round++;
      files.clear();
      mark(false);
    },
  };
}
