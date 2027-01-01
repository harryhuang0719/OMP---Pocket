import { able } from "../src/lifecycle.ts";
import { diagnostics } from "./diagnostics.ts";
import { testRoomLabel } from "./system-copy.ts";
import { localizedLabels, onLanguageChange, quantity, msg, uiLocale } from "./locale.ts";
import { askingTicket, createInbox, destination, type InboxMode } from "./inbox.ts";
import { resultKind, stateWord, waited, waitsFor, waitWord } from "./brief.ts";
import { $, el, glyph, hhmm, toast } from "./render.ts";
import type { Activity, Stage } from "../src/activity.ts";
import type { Room, Catalog } from "./ui.ts";
import type { ReplyRequest } from "../src/reply-parts.ts";
import type { UsageRequest } from "../src/usage-types.ts";
import type { VoiceRequest } from "../src/voice-types.ts";
import { alerts, type seenRows } from "./alerts.ts";
import { joining } from "./joining.ts";
import { downloads } from "./downloads.ts";
import { roomRef, displayTitle, type Ticket, type Organize } from "../src/shared.ts";

export type Peer = {
  id: string;
  control: boolean;
  epoch: number;
  connected: number;
  // `detail` is null until this device's owner chose. Older hosts leave it out.
  push?: {
    mode: "off" | "all" | "important";
    key: string;
    failed: boolean;
    detail?: boolean | null;
    lost?: "all" | "important";
    // A Mac on which a result can wait until its owner has left. Every other host leaves it out.
    rests?: true;
  };
  // Another device asks to join.
  asking?: { code: string; kind?: import("../src/channel.ts").DeviceKind; full: boolean };
};
export type Auxiliary =
  | { op: "admit"; code: string; allow: boolean }
  | ReplyRequest
  | UsageRequest
  | VoiceRequest
  | import("../src/lifecycle.ts").FinishRequest
  | import("../src/project-hub.ts").HubRequest
  | import("../src/resource-types.ts").ResourceRequest
  | import("../src/material-types.ts").MaterialRequest
  | import("../src/assignment.ts").TeamRequest
  | { op: "intakeCount"; epoch: number }
  | { op: "shareCheck"; epoch: number }
  | { op: "board" }
  | import("../src/waiting-types.ts").WaitingSeen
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
  | { op: "take"; epoch: number }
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
  | { op: "named"; room: string; row: string; path: string }
  | { op: "download"; room: string; key: string; offset: number }
  | { op: "push"; mode: string; subscription: PushSubscriptionJSON | null }
  | { op: "pushDetail"; detail: boolean }
  | { op: "pushTest" };
type Panel = "tasks" | "get" | "notify" | "health";
const labels: Record<Stage, string> = localizedLabels({
  started: "已开始",
  progress: "进行中",
  waiting: "等你处理",
  resumed: "已继续",
  finished: "已完成",
  stopped: "已停止",
  failed: "失败",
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
  // Select a session and go to the start of one reply.
  read: (id: string, row: string) => void;
  // Whether that reply is on the page and nobody has written after it. A cleared screen hides it.
  shows: (room: Room, row: string) => boolean;
  followInbox: (row: HTMLElement, mode: InboxMode, open: () => void) => void;
  inboxLayout: () => void;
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
  keep: () => string[];
  records: () => void;
  online: () => boolean;
  seen: ReturnType<typeof seenRows>;
}) {
  const panel = $<HTMLDialogElement>("center"),
    content = $("centerContent"),
    result = $("centerResult"),
    taskList = $("jobList"),
    events = $("activityEvents");
  const peer = () => o.catalog().client;
  const allowed = () => peer()?.control !== false;
  const tickets = () => o.catalog().library?.completed ?? [];
  const note = (text: string) => {
    result.textContent = text;
    result.hidden = !text;
  };
  const notification = alerts(peer, o.send, note),
    newcomers = joining(peer, o.send);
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
    clock = 0;
  const mark = (show: boolean) => {
    for (const id of ["dockTasks", "taskSide", "taskRecent", "taskInfo"])
      $(id).classList.toggle("attention", show);
  };
  function visit(id: string) {
    const r = o.rooms().find((r) => r.id === id);
    if (!r) return;
    panel.close();
    o.choose(id);
    // The answer goes into the session, so this is where its result is read.
    const asked = askingTicket(r, tickets());
    if (asked?.unread && allowed()) void o.manage({ kind: "reviewTask", id: asked.id, read: true });
    const q = o.current()?.question;
    if (q && !q.sent && allowed()) o.answer();
  }
  function tick() {
    for (const item of Array.from(content.querySelectorAll<HTMLTimeElement>("time[data-began]")))
      item.textContent = elapsed(Date.now() - Number(item.dataset.began));
    for (const item of Array.from(content.querySelectorAll<HTMLTimeElement>("time[data-since]")))
      item.textContent = waited(Date.now() - Number(item.dataset.since));
  }
  // The conversation ends with this result and there is no file or change to open with it.
  // A page over the conversation would only repeat what stands there.
  function endsWith(room: Room, t: Ticket) {
    const latest = tickets().reduce<Ticket | undefined>(
      (last, x) => (x.ref === t.ref && (!last || x.at > last.at) ? x : last),
      undefined,
    );
    return (
      latest?.id === t.id &&
      t.kind === "finished" &&
      !t.count &&
      t.format !== "patch" &&
      !room.working &&
      !!t.row &&
      o.shows(room, t.row)
    );
  }
  function showResult(t: Ticket, fast = false) {
    if (!allowed()) return note(msg("请先连接电脑。"));
    const epoch = peer()?.epoch;
    panel.close();
    o.dismiss();
    const room = o.rooms().find((r) => roomRef(r) === t.ref && r.access === "control" && !r.waiting);
    if (room && endsWith(room, t)) {
      o.read(room.id, t.row!);
      if (t.unread) void o.manage({ kind: "reviewTask", id: t.id, read: true });
      return;
    }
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
  // Over a list the answer to a tap lies on the last rows, so it goes again. A toast would be hidden
  // behind this sheet.
  let passing = 0;
  const brief = (text: string) => {
    note(text);
    clearTimeout(passing);
    passing = window.setTimeout(() => {
      if (result.textContent === text) note("");
    }, 4000);
  };
  const inbox = createInbox({
    ...o,
    note: brief,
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
            current && askingTicket(current, lib.completed) === t
              ? stateWord("question")
              : stateWord(resultKind(t)),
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
      row.onclick = () => (filesOnly ? showResult(t) : o.followInbox(row, "all", () => showResult(t)));
      box.append(row);
    }
  }
  const health = diagnostics({ ...o, nameOf, allowed, visible: () => panel.open && tab === "health" });
  $("healthInfo").onclick = () => open("health");
  $("mobileHistory").onclick = () => {
    if (!allowed()) return;
    panel.close();
    o.dismiss();
    o.records();
  };
  function draw() {
    const activity = o.catalog().activity ?? [],
      list = o.rooms(),
      p = peer();
    const last = new Map<string, Activity>();
    for (const event of activity) if (!last.has(event.room)) last.set(event.room, event);
    const next = JSON.stringify([
      activity[0]?.seq,
      o.catalog().library?.completed.map((x) => [x.id, x.unread]),
      o.catalog().library?.waiting,
      o.catalog().library?.waitingUnreadable,
      o.online(),
      o.catalog().library?.marks,
      list.map((r) => [
        r.id,
        r.alias,
        r.working,
        r.background,
        r.leftover,
        r.backgroundWork,
        r.retry,
        r.waiting,
        r.asks,
        r.now?.approve,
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
    const together = p?.connected ?? 0;
    // Only a computer with an older Pocket lets a single device act.
    const watching = p?.control === false,
      older = !o.demo && (o.catalog().version ?? 0) < able.everyone;
    $("claimControl").hidden = !watching;
    $("devicesHere").hidden = !watching && (older || together < 2);
    $("devicesHere").textContent = watching
      ? msg("这台电脑上的 Pocket 是旧版，一次只有一台设备能操作。更新后可以同时用。")
      : together + msg(" 台设备已连接，都可以操作。");
    if (inbox.present()) {
      tick();
      content.scrollTop = held;
      inbox.settle();
      return;
    }
    past();
    const active = (r: Room) => r.working || r.waiting || r.stopping || r.pending;
    const priority = (r: Room) => (waitWord(r) ? 0 : active(r) ? 1 : last.has(r.id) ? 2 : 3);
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
      const held = waitWord(r);
      b.dataset.kind = held ? "waiting" : live ? "live" : (end ?? "idle");
      b.setAttribute("aria-current", String(r.id === o.current()?.id));
      const title = el("span", "jobLabel");
      const state =
        held ||
        (r.stopping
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
                      : msg("就绪"));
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
      b.onclick = () => o.followInbox(b, "all", () => visit(r.id));
      taskList.append(b);
      if (prev === r.id) b.focus({ preventScroll: true });
    }
    if (!list.length && !o.catalog().library?.completed.length)
      taskList.append(el("p", "emptyNote", msg("还没有打开的会话。用 /new 新建，或从最近会话继续。")));
    const known = activity
      .filter(
        (e) =>
          list.some((r) => r.id === e.room) &&
          !tickets().some((t) => t.room === e.room && t.start === e.start),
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
  function select(next: Panel, detail = false, initial?: InboxMode, row?: string) {
    if (tab === "health" && next !== "health") health.clear();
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
    if (tab === "health") health.open(detail);
    if (tab === "tasks") {
      inbox.enter(initial, row);
      signature = "";
      draw();
    }
    if (tab === "get") {
      past(true);
      void files.list();
    }
    if (tab === "notify") notification.paint();
  }
  // `row`: the row of Codex the list is opened for.
  function open(which: Panel | "resources" = "tasks", initial?: InboxMode, row?: string) {
    o.dismiss();
    if (!panel.open) {
      panel.showModal();
      window.clearInterval(clock);
      clock = window.setInterval(() => {
        // Drawn first: a session at work gets its clock from the tick.
        inbox.follow();
        tick();
      }, 1000);
    }
    select(which === "resources" ? "health" : which, which === "resources", initial, row);
  }
  function sync() {
    const supported = !!peer() || o.demo;
    $("healthInfo").hidden = !supported;
    $("mobileHistory").hidden = o.demo || !allowed() || (o.catalog().version ?? 0) < 20;
    health.sync();
    for (const id of ["dockTasks", "taskSide", "taskInfo", "taskRecent"]) $(id).hidden = !supported;
    $("getInfo").hidden = !peer() || !allowed() || o.current()?.access !== "control" || !!o.current()?.lab;
    $("saveDrafts").hidden = !peer();
    const latest = o.catalog().activity?.[0];
    if (started && latest && latest.seq > high && Date.now() - latest.at < 18000) {
      const r = o.rooms().find((r) => r.id === latest.room);
      const here = r && o.current()?.id === r.id;
      const answering =
        here &&
        (latest.kind === "waiting" || latest.kind === "resumed") &&
        (!!r.question || $("questionDialog").hasAttribute("open"));
      // What OMP adds to a finished answer is no second result.
      const quiet = latest.kind === "started" || latest.adds || answering;
      if (r && !quiet && !document.hidden && !panel.open) {
        const inTeam = !$("station").hidden && $("station").dataset.tab === "team";
        const whom = !inTeam && o.current()?.id === r.id ? "" : nameOf(r) + " · ";
        const detail = latest.kind === "progress" ? " · " + elapsed(latest.at - latest.start) : "";
        const review = latest.kind === "finished" && o.catalog().library?.reviewScopes?.[latest.room]?.ready;
        const need = (latest.kind === "waiting" || latest.kind === "finished") && waitsFor(r);
        toast(
          whom +
            (review ? msg("改稿回来了，等你验收") : need ? stateWord(need) : labels[latest.kind]) +
            detail,
        );
      }
      if (!panel.open && latest.kind !== "started") mark(true);
    }
    inbox.sync();
    newcomers.sync();
    notification.sync();
    void notification.check();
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
  // Whoever comes back to an open list, or changes its language, sees it as it is then.
  const anew = () => {
    signature = "";
    inbox.renew();
  };
  document.addEventListener("visibilitychange", anew);
  onLanguageChange(anew);
  const claim = $<HTMLButtonElement>("claimControl");
  claim.onclick = async () => {
    const epoch = peer()?.epoch;
    if (allowed() || claim.disabled || epoch === undefined) return;
    claim.disabled = true;
    try {
      await o.send({ op: "take", epoch });
    } catch {
      note(msg("另一台设备正在操作，请稍后再试。"));
    } finally {
      claim.disabled = false;
    }
  };
  for (const name of ["dockTasks", "taskSide", "taskInfo", "taskRecent"]) $(name).onclick = () => open();
  $("getInfo").onclick = () => open("get");
  $("pushLost").onclick = () => open("notify");
  $("centerClose").onclick = () => panel.close();
  $("centerRefresh").onclick = () => (tab === "health" ? health.refresh() : void files.list());
  for (const b of Array.from(panel.querySelectorAll<HTMLButtonElement>("[data-panel]")))
    b.onclick = () => select(b.dataset.panel as Panel);
  panel.onclose = () => {
    if (panel.open) return;
    inbox.leave();
    health.clear();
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
      const to = destination(id, {
        rooms: o.rooms(),
        results: tickets(),
        waiting: o.catalog().library?.waiting,
        allowed: allowed(),
      });
      if (to.result) return showResult(to.result, fast);
      if (to.room) {
        o.dismiss();
        visit(to.room);
      } else open("tasks", undefined, to.row);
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
      health.clear();
      files.clear();
      mark(false);
    },
  };
}
