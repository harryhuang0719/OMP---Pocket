import { testRoomLabel } from "./system-copy.ts";
import { quantity, msg, uiLocale } from "./locale.ts";
import { $, el, glyph, hhmm } from "./render.ts";
import {
  displayTitle,
  roomRef,
  spokenTitle,
  type Ticket,
  type InboxHints,
  type Organize,
} from "../src/shared.ts";
import type { Room, Catalog } from "./ui.ts";
import type { Auxiliary } from "./center.ts";
import { returnDigest } from "./away.ts";
import { able } from "../src/lifecycle.ts";
import { approvalLine, asks, resultKind, stateWord, waitsFor, waitWord, workLine } from "./brief.ts";

const emptyHints = (): InboxHints => ({ questions: [], projects: [], filenames: {} });
export type InboxMode = "attention" | "projects" | "all";
type Section = InboxMode;
type Clearing = Extract<Organize, { kind: "caughtUp" }>;
type Block = { key: string; name: string; open?: string; buttons: HTMLElement[] };
// The result with the question this session waits with, by the same rule as the workbench:
// Session.carries, and the oldest one of these.
export function askingTicket(r: Room, tasks: Ticket[]) {
  if (!asks(r)) return;
  const ref = roomRef(r),
    asked = r.askedAt ?? 0;
  return tasks.findLast(
    (t) =>
      t.kind === "finished" &&
      asked >= t.start - 150 &&
      asked <= t.at &&
      (t.room === r.id || (!!ref && t.ref === ref)),
  );
}
export function inboxCount(rooms: Room[], tasks: Ticket[]) {
  const asked = new Set(rooms.map((r) => askingTicket(r, tasks)));
  return (
    rooms.filter((r) => waitsFor(r) || (!r.waiting && r.queue?.paused)).length +
    tasks.filter((t) => t.unread && !asked.has(t)).length
  );
}
export function ticketVerb(t: Ticket, fast: boolean) {
  if (t.kind !== "finished") return msg("核对");
  if (t.count > 1) return msg("看成果");
  if (fast && t.format)
    return {
      sheet: msg("看表格"),
      pdf: msg("看 PDF"),
      slides: msg("看文稿"),
      document: msg("看文档"),
      code: msg("看代码"),
      patch: msg("看改动"),
      image: msg("看图片"),
      file: msg("看文件"),
    }[t.format];
  return t.count ? msg("看成果") : t.reply ? msg("看回复") : msg("查看");
}
const when = (t: number) =>
  new Date(t).toDateString() === new Date().toDateString()
    ? hhmm(t)
    : new Date(t).toLocaleDateString(uiLocale(), { month: "numeric", day: "numeric" });
export function createInbox(o: {
  catalog: () => Catalog;
  current: () => Room | undefined;
  rooms: () => Room[];
  hasDraft: (room: Room) => boolean;
  online: () => boolean;
  visible: () => boolean;
  demo: boolean;
  demoStart: () => void;
  refresh: () => void;
  open: () => void;
  visit: (id: string) => void;
  openQueue: (id: string) => void;
  openProject: (id: string) => void;
  show: (t: Ticket, fast?: boolean) => void;
  followInbox: (row: HTMLElement, mode: InboxMode, open: () => void) => void;
  inboxLayout: () => void;
  manage: (c: Organize) => Promise<boolean>;
  send: (q: Auxiliary, signal?: AbortSignal) => Promise<any>;
}) {
  const sheet = $("centerContent"),
    jobs = $("jobList"),
    past = $("pastJobs"),
    events = $("activityEvents"),
    modes = $("inboxModes");
  const quick = $("taskQuick"),
    number = $("inboxCount");
  const digest = returnDigest({
    open: o.open,
    demo: o.demo,
    name: (id, ref) => {
      const r = o.rooms().find((r) => r.id === id || (!!ref && roomRef(r) === ref));
      return spokenTitle(displayTitle(o.catalog().library?.marks[ref], givenName(ref, r) ?? ""));
    },
  });
  let mode: Section = "attention",
    hints = emptyHints(),
    generation = 0,
    last = "",
    cleared: (Clearing & { count: number }) | undefined,
    attempt: AbortController | undefined;
  const entitled = () => !!o.catalog().client?.control && o.online() && (o.catalog().version ?? 0) >= 14;
  const permitted = () => entitled() && o.visible();
  const tasks = () => o.catalog().library?.completed ?? [];
  function clean() {
    ++generation;
    attempt?.abort();
    attempt = undefined;
    hints = emptyHints();
    last = "";
    jobs.replaceChildren();
    past.replaceChildren();
    events.replaceChildren();
  }
  function askHints() {
    const c = o.catalog(),
      who = c.client!;
    const name = JSON.stringify([
      who.id,
      who.epoch,
      o.rooms().map((r) => [r.id, r.question?.id, r.question?.sent]),
      tasks().map((x) => x.id),
      mode === "projects",
    ]);
    if (!permitted() || mode === "all" || name === last) return;
    last = name;
    const version = ++generation;
    attempt?.abort();
    const signal = (attempt = new AbortController()).signal;
    void o
      .send({ op: "inbox", epoch: who.epoch }, signal)
      .then((reply: InboxHints) => {
        if (
          signal.aborted ||
          version !== generation ||
          !permitted() ||
          o.catalog().client?.id !== who.id ||
          o.catalog().client?.epoch !== who.epoch
        )
          return;
        hints = reply;
        draw();
      })
      .catch(() => {
        // The live list still works with session labels alone.
        if (version === generation && permitted()) last = "";
      });
  }
  function project(ref: string, r?: Room) {
    if (o.demo && r?.info?.project) return { name: r.info.project, key: "demo/" + r.info.project };
    const k = ref.slice(2);
    const registered = ref.startsWith("m:") ? hints.projects.find((p) => p.keys.includes(k)) : undefined;
    if (registered) return { name: registered.name, key: "project/" + registered.id, open: registered.id };
    if (r?.lab) return { name: msg("隔离测试"), key: "lab" };
    if (ref.startsWith("w:") || r?.info?.kind === "workspace")
      return { name: msg("隔离工作区"), key: "workspace" };
    const label = r?.info?.project || o.catalog().desktop?.find((x) => x.key === k)?.project || msg("Mac");
    const name = /^Mac-[a-f0-9]{8}$/i.test(label) ? msg("Pocket 原生") : label;
    return { name, key: "unregistered/" + name };
  }
  function givenName(ref: string, r?: Room) {
    const c = o.catalog(),
      key = ref.slice(2);
    return (
      (r ? testRoomLabel(r) : undefined) ??
      (ref.startsWith("m:")
        ? c.desktop?.find((x) => x.key === key)?.alias
        : c.archive?.find((x) => x.short === key)?.alias)
    );
  }
  function alias(ref: string, r?: Room) {
    return displayTitle(o.catalog().library?.marks[ref], givenName(ref, r) ?? msg("会话 ") + ref.slice(2));
  }
  function line(title: string, desc: string, action: string, icon: string, kind: string, run: () => void) {
    const btn = el("button", "jobEntry inboxLine");
    btn.type = "button";
    btn.dataset.kind = kind;
    const mark = el("i", "inboxIcon"),
      label = el("span", "jobLabel");
    mark.append(glyph(icon));
    label.append(el("strong", "", title), el("small", "", desc));
    btn.append(mark, label, el("span", "inboxAction", action), glyph("right", "inboxChevron"));
    btn.onclick = () => {
      if (permitted()) o.followInbox(btn, mode, run);
    };
    return btn;
  }
  function header(parent: HTMLElement, name: string, count: number, id?: string) {
    const h = el("h3", "inboxHead");
    if (id) {
      const button = el("button", "", name);
      button.type = "button";
      button.append(glyph("right"));
      button.title = msg("打开项目");
      button.onclick = () => {
        if (permitted()) o.openProject(id);
      };
      h.append(button);
    } else h.append(el("span", "", name));
    h.append(el("small", "", String(count)));
    parent.append(h);
  }
  function roomButton(r: Room, grouped: boolean) {
    const ref = roomRef(r),
      name = alias(ref, r),
      issuer = project(ref, r).name;
    const q = r.question;
    const hint = q && !q.sent ? hints.questions.find((a) => a.room === r.id && a.key === q.id) : undefined;
    const need = waitsFor(r);
    const ready = !!q && !q.sent && r.access === "control";
    const draft = ready && o.hasDraft(r);
    const asked = askingTicket(r, tasks());
    const reply = asks(r);
    const queue = !!r.queue?.paused && !r.waiting && !reply;
    const run = () => (queue ? o.openQueue(r.id) : o.visit(r.id));
    let state = r.waiting
      ? ready
        ? draft
          ? msg("已留草稿 · 可在手机回答")
          : msg("可在手机回答")
        : q?.sent
          ? msg("等待 Mac 确认")
          : msg("需在 Mac 处理")
      : reply
        ? asked
          ? when(asked.at)
          : ""
        : queue
          ? msg("队列暂停 · ") + r.queue!.items.length + msg(" 条待发")
          : r.stopping
            ? msg("停止中")
            : r.background
              ? msg("后台运行")
              : r.tool
                ? msg("执行 ") + (r.info?.executing || msg("工具"))
                : r.working
                  ? msg("运行中")
                  : r.pending
                    ? msg("排队中")
                    : msg("就绪");
    const doing = r.working && !r.waiting && !queue && !r.stopping ? workLine(r.now) : "";
    if (doing) state = doing;
    else if (r.now?.approve) state = approvalLine(r.now.approve.tool, r.now.approve.doing);
    else if (r.working && !r.waiting && !queue && r.progress?.steps)
      state += " · " + quantity(r.progress.steps, " 次工具");
    // Elsewhere the heading above the row says what it waits for.
    const parts = grouped ? [need && stateWord(need)].filter(Boolean) : [issuer];
    if (hint && name !== issuer) parts.push(name);
    const describeOnly = ready && !!hint && parts.length > 0;
    if (!describeOnly && state) parts.push(state);
    if (r.access === "view") parts.push(msg("只读"));
    const action = ready
      ? draft
        ? msg("续答")
        : hint?.kind === "editor"
          ? msg("填写")
          : hint
            ? msg("选择")
            : msg("回答")
      : queue
        ? msg("看队列")
        : reply && r.access === "control"
          ? msg("回复")
          : need
            ? msg("查看")
            : msg("进入");
    const btn = line(
      hint?.title || name,
      parts.join(" · "),
      action,
      ready || reply ? "enter" : queue ? "list" : r.waiting ? "pc" : r.working ? "activityIcon" : "clock",
      r.waiting || reply || queue ? "waiting" : r.working ? "live" : "idle",
      run,
    );
    btn.dataset.room = r.id;
    if (asked) btn.dataset.ticket = asked.id;
    if (describeOnly) btn.querySelector(".jobLabel")!.append(el("span", "inboxAssist", state));
    if (r.working && r.progress && !r.waiting && !queue) {
      const time = el("time", "inboxTime");
      time.dataset.began = String(r.progress.start);
      btn.querySelector(".inboxAction")!.replaceWith(time);
    }
    return btn;
  }
  function receipt(t: Ticket, grouped: boolean) {
    const r = o.rooms().find((r) => roomRef(r) === t.ref),
      name = alias(t.ref, r);
    const filename = hints.filenames[t.id];
    const asking = !!r && askingTicket(r, tasks()) === t;
    const state = asking
      ? stateWord("question")
      : t.kind !== "finished"
        ? stateWord(resultKind(t))
        : t.count
          ? quantity(t.count, " 份成果")
          : t.format === "patch"
            ? msg("代码改动")
            : msg("回复");
    const projectName = project(t.ref, r).name;
    const source = grouped || (!filename && name === projectName) ? "" : projectName;
    const showState = asking || t.kind !== "finished" || t.count > 1 || (!source && !filename);
    const desc = [source, filename && name !== source ? name : "", showState ? state : "", when(t.at)]
      .filter(Boolean)
      .join(" · ");
    const wrap = el("div", "inboxReceipt");
    const b = line(
      filename || name,
      desc,
      ticketVerb(t, true),
      t.kind === "failed" ? "pulseIcon" : t.format === "patch" ? "shellIcon" : t.count ? "documents" : "list",
      t.kind,
      () => o.show(t, true),
    );
    b.classList.add("receipt-row");
    b.dataset.ticket = t.id;
    const mark = el("button", "reviewToggle");
    mark.type = "button";
    mark.dataset.reviewId = t.id;
    mark.setAttribute("aria-label", (t.unread ? msg("标为已看") : msg("标为未看")) + " · " + name);
    mark.title = t.unread ? msg("标为已看") : msg("标为未看");
    mark.append(glyph(t.unread ? "tick" : "eye"));
    wrap.dataset.review = t.unread ? "new" : "seen";
    mark.onclick = async () => {
      if (mark.disabled || !permitted()) return;
      mark.disabled = true;
      const ok = await o.manage({ kind: "reviewTask", id: t.id, read: !!t.unread });
      if (!ok && mark.isConnected) mark.disabled = false;
    };
    wrap.append(b, mark);
    return wrap;
  }
  // One tap for everything that only wants to be seen. What OMP waits for has to be answered,
  // so that stays in the list.
  function clearance(rooms: Room[], results: Ticket[]) {
    // The list of results answers a tap at once, the sessions follow a moment later.
    const open = rooms.filter(
        (r) => asks(r) && !cleared?.asked.some((q) => q.room === r.id && q.at === r.askedAt),
      ),
      fresh = results.filter((t) => t.unread),
      asked = open.map((r) => ({ room: r.id, at: r.askedAt ?? 0 })),
      carried = open.map((r) => askingTicket(r, results)),
      count = open.length + fresh.filter((t) => !carried.includes(t)).length;
    if (!o.demo && (o.catalog().version ?? 0) < able.everyone) return;
    if (count) cleared = undefined;
    else if (!cleared) return;
    const box = el("div", "inboxClear"),
      button = el("button", "", cleared ? msg("撤销") : msg("全部标为已看"));
    button.type = "button";
    if (cleared) box.append(el("span", "", msg("已看 ") + quantity(cleared.count, " 项")));
    else button.prepend(glyph("tick"));
    box.append(button);
    button.onclick = async () => {
      if (button.disabled || !permitted()) return;
      button.disabled = true;
      const change: Clearing = cleared
        ? { kind: "caughtUp", tasks: cleared.tasks, asked: cleared.asked, value: false }
        : { kind: "caughtUp", tasks: fresh.map((t) => t.id), asked, value: true };
      const ok = await o.manage(change);
      if (ok) cleared = change.value ? { ...change, count } : undefined;
      else if (button.isConnected) button.disabled = false;
      if (ok && permitted()) o.refresh();
    };
    return box;
  }
  function draw() {
    if (!permitted() || mode === "all") return;
    askHints();
    const top = sheet.scrollTop,
      focus = document.activeElement as HTMLElement | null;
    const prior = focus?.dataset.room || focus?.dataset.ticket || focus?.dataset.reviewId;
    jobs.replaceChildren();
    past.replaceChildren();
    events.replaceChildren();
    if (o.catalog().library?.storageIssue)
      jobs.append(el("p", "file-note", msg("Mac 暂时不能保存已看状态。")));
    const rooms = o.rooms(),
      results = tasks();
    if (mode === "projects") {
      const groups = new Map<string, Block>();
      const add = (p: { name: string; key: string; open?: string }, button: HTMLElement) => {
        let entry = groups.get(p.key);
        if (!entry) {
          entry = { ...p, buttons: [] };
          groups.set(p.key, entry);
        }
        // Group labels can collide. Only the registered id may authorize
        // a second item from here. The label is just for display.
        if (p.open) {
          const link = button.matches(".inboxLine")
            ? button
            : button.querySelector<HTMLElement>(".inboxLine");
          if (link) link.dataset.inboxProject = p.open;
        }
        entry.buttons.push(button);
      };
      for (const r of [...rooms].sort((a, b) => Number(!!waitWord(b)) - Number(!!waitWord(a))))
        add(project(roomRef(r), r), roomButton(r, true));
      for (const t of results)
        add(
          project(
            t.ref,
            rooms.find((s) => roomRef(s) === t.ref),
          ),
          receipt(t, true),
        );
      for (const p of hints.projects)
        if (!groups.has("project/" + p.id))
          groups.set("project/" + p.id, { name: p.name, key: p.id, open: p.id, buttons: [] });
      for (const g of groups.values()) {
        header(jobs, g.name, g.buttons.length, g.open);
        jobs.append(...g.buttons);
        if (!g.buttons.length) jobs.append(el("p", "file-note", msg("点项目名查看设置或开始会话。")));
      }
      if (!groups.size) jobs.append(el("p", "file-note", msg("暂无项目记录。可以从 /project 开始。")));
    } else {
      const section = (host: HTMLElement, title: string, items: HTMLElement[]) => {
        if (items.length) {
          header(host, title, items.length);
          host.append(...items);
        }
      };
      const clear = clearance(rooms, results);
      if (clear) jobs.append(clear);
      const asked = new Set(rooms.map((r) => askingTicket(r, results)));
      const open = results.filter((t) => t.unread && !asked.has(t));
      for (const need of ["question", "approval", "waiting"] as const)
        section(
          jobs,
          stateWord(need),
          rooms
            .filter((r) => (waitsFor(r) || (!r.waiting && r.queue?.paused && "waiting")) === need)
            .map((r) => roomButton(r, false)),
        );
      for (const kind of ["failed", "cut", "stopped"] as const)
        section(
          past,
          stateWord(kind),
          open.filter((t) => resultKind(t) === kind).map((t) => receipt(t, false)),
        );
      section(
        past,
        msg("新成果"),
        open
          .filter((t) => t.kind === "finished" && (t.count || t.format === "patch"))
          .map((t) => receipt(t, false)),
      );
      section(
        past,
        msg("新回复"),
        open
          .filter((t) => t.kind === "finished" && !t.count && t.format !== "patch")
          .map((t) => receipt(t, false)),
      );
      section(
        events,
        msg("进行中"),
        rooms
          .filter(
            (r) =>
              !r.queue?.paused &&
              (!r.waiting || r.question?.sent) &&
              (r.working || r.pending || r.question?.sent),
          )
          .map((r) => roomButton(r, false)),
      );
      if (jobs.children.length === Number(!!clear) && !past.children.length && !events.children.length) {
        const done = el("div", "inboxDone");
        done.append(
          glyph("tick"),
          el("strong", "", msg("暂无待处理事项")),
          el("span", "", msg("查看项目或全部记录可回到之前的工作。")),
        );
        jobs.append(done);
      }
    }
    if (prior)
      Array.from(sheet.querySelectorAll<HTMLElement>("[data-room],[data-ticket],[data-review-id]"))
        .find(
          (x) =>
            (focus?.dataset.reviewId ? x.dataset.reviewId : x.dataset.room || x.dataset.ticket) === prior,
        )
        ?.focus({ preventScroll: true });
    sheet.scrollTop = top;
    o.inboxLayout();
  }
  function reset() {
    clean();
    digest.reset();
    cleared = undefined;
    mode = "attention";
    number.hidden = quick.hidden = true;
    modes.hidden = true;
    badge(0);
  }
  function badge(n: number) {
    const value = n > 99 ? "99+" : String(n);
    const flag = n ? n + msg(" 条待办") : msg("任务中心");
    for (const id of ["taskSide", "dockTasks", "taskRecent", "taskInfo", "taskQuick"]) {
      const b = $(id);
      b.classList.toggle("attention", n > 0);
      b.setAttribute("aria-label", flag);
      b.title = flag;
    }
    number.hidden = !n;
    number.textContent = value;
    $("quickCount").textContent = value;
    quick.hidden = !n || !entitled();
    $("shell").classList.toggle("has-inbox", !quick.hidden);
  }
  function sync() {
    digest.sync(o.catalog(), o.rooms(), o.online());
    if (!entitled()) {
      if (last || hints.questions.length) clean();
      modes.hidden = true;
      badge(0);
      return;
    }
    badge(inboxCount(o.rooms(), tasks()));
  }
  function present() {
    modes.hidden = !entitled();
    $("inboxTry").hidden = !o.demo;
    for (const n of modes.querySelectorAll("button[data-inbox-mode]"))
      n.setAttribute("aria-pressed", String(n.getAttribute("data-inbox-mode") === mode));
    if (modes.hidden || mode === "all") return false;
    draw();
    return true;
  }
  function set(which: Section) {
    mode = which;
    sheet.scrollTop = 0;
    if (which === "all") clean();
    o.refresh();
  }
  for (const n of modes.querySelectorAll<HTMLButtonElement>("button[data-inbox-mode]")) {
    n.onclick = () => set(n.dataset.inboxMode as Section);
  }
  const example = $<HTMLButtonElement>("inboxTry");
  example.onclick = () => {
    if (o.demo && !example.disabled) {
      o.demoStart();
      example.textContent = msg("离线示例");
      example.disabled = true;
      set("attention");
    }
  };
  quick.onclick = o.open;
  return {
    sync,
    present,
    reset,
    draw,
    enter(initial: InboxMode = "attention") {
      mode = initial;
      digest.hideBar();
      last = "";
    },
    leave() {
      clean();
      digest.clear();
      cleared = undefined;
      modes.hidden = true;
      $("inboxTry").hidden = true;
    },
  };
}
