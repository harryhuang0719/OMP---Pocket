import { testRoomLabel } from "./system-copy.ts";
import { isEnglish, quantity, msg, uiLocale } from "./locale.ts";
import { $, el, glyph, hhmm } from "./render.ts";
import {
  displayTitle,
  roomRef,
  spokenTitle,
  type Ticket,
  type InboxHints,
  type LibraryView,
  type Organize,
} from "../src/shared.ts";
import type { WaitingItem } from "../src/waiting-types.ts";
import type { Room, Catalog } from "./ui.ts";
import type { Auxiliary } from "./center.ts";
import { returnDigest } from "./away.ts";
import { able } from "../src/lifecycle.ts";
import { approvalLine, asks, resultKind, stateWord, waited, waitsFor, waitWord, workLine } from "./brief.ts";
import { activeSite, siteName } from "./sites.ts";
import type { seenRows } from "./alerts.ts";

const emptyHints = (): InboxHints => ({ questions: [], projects: [], filenames: {} });
export type InboxMode = "attention" | "projects" | "all";
type Section = InboxMode;
type Clearing = Extract<Organize, { kind: "caughtUp" }>;
// What one tap clears: what OMP holds, and the rows of Codex by their keys.
export type Cleared = Pick<Clearing, "tasks" | "asked"> & { keys: string[]; count: number };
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
// Where a tap on an alert leads: to a result, an open session, or what a session that is gone finished
// last. Anything else leads to the list, and the key of a row of Codex to that row in it.
export function destination(
  id: string,
  o: { rooms: Room[]; results: Ticket[]; waiting?: WaitingItem[]; allowed: boolean },
): { result?: Ticket; room?: string; row?: string } {
  const here = o.rooms.some((r) => r.id === id),
    result = o.results.find((t) => t.id === id || (!here && t.room === id));
  if (result && o.allowed) return { result };
  if (here) return { room: id };
  return { row: o.waiting?.find((w) => w.key === id)?.key };
}
type Span = { top: number; height: number };
// How far a list still has to go until this row stands in its middle. One that is taller than the list
// begins at its top, where reading begins.
export const toMiddle = (row: Span, list: Span) =>
  row.top - list.top - Math.max(0, (list.height - row.height) / 2);
export function inboxCount(rooms: Room[], tasks: Ticket[], waiting: WaitingItem[] = []) {
  const asked = new Set(rooms.map((r) => askingTicket(r, tasks)));
  return (
    rooms.filter((r) => waitsFor(r) || (!r.waiting && r.queue?.paused)).length +
    tasks.filter((t) => t.unread && !asked.has(t)).length +
    waiting.filter((w) => !w.seen).length
  );
}
// Sessions of Codex that wait for the owner. The computer decides which, in what order and what they
// say. This page only shows them. The same words stand in the menu on the Mac (macos/Waiting.swift).
export function waitingWords(w: Pick<WaitingItem, "state" | "line" | "ask">) {
  // A question that must not be shown arrives as dots.
  const question = w.ask === "…" ? "" : w.ask;
  switch (w.state) {
    case "queued":
      return msg("已排队");
    case "failed":
      return w.line ? msg("失败：") + w.line : msg("失败");
    case "question":
      return question || w.line || msg("有问题要问你");
    default:
      return w.line || question || msg("写完了");
  }
}
// Colour and weight tell the eye that a row was seen. A screen reader gets the word.
export const seenWord = (w: WaitingItem) => (w.seen ? [el("span", "inboxAssist", msg("已看"))] : []);
export const waitingIcon = (w: WaitingItem) =>
  ({ queued: "clock", failed: "warningMark", question: "prompt", finished: "tick" })[w.state] ?? "tick";
// With the name of the computer when it is not the one this page belongs to.
export function answerAt(host = "", state?: WaitingItem["state"]) {
  // The owner has answered this one already. Codex takes it once the session is open there.
  if (state === "queued")
    return !host
      ? msg("已排队，在电脑上打开这个会话就会处理")
      : isEnglish()
        ? "Queued. Codex gets to it when this session is open on " + host
        : "已排队，在 " + host + " 上打开这个会话就会处理";
  return !host
    ? msg("请在电脑上的 Codex 窗口里回复")
    : isEnglish()
      ? "Answer in the Codex window on " + host
      : "请在 " + host + " 上的 Codex 窗口里回复";
}
// The page is not told the reason. The command on that computer says it.
export const unreadableAt = (host = "") =>
  !host
    ? msg("Mac 现在读不到 Codex，在 Mac 上运行 ./omp-pocket codex 看原因")
    : host +
      (isEnglish()
        ? " cannot read Codex now. Run ./omp-pocket codex on that computer to see why"
        : " 现在读不到 Codex，在那台电脑上运行 ./omp-pocket codex 看原因");
// Whoever types the command has to see it in one piece. A browser would end a line at its hyphen.
export function unreadableLine(kind: string, host = "") {
  const text = unreadableAt(host),
    command = "./omp-pocket codex",
    at = text.lastIndexOf(command),
    line = el("p", kind, text.slice(0, at));
  line.append(el("span", "codexCommand", command), text.slice(at + command.length));
  return line;
}
// `shown`: the rows of a list that is open. They stay as and where they are until it is opened again
// or nobody has touched it for a while, also those of a session that went on since. A new one comes
// below them.
export function codexGroup(from?: Pick<LibraryView, "waiting" | "waitingUnreadable">, shown?: WaitingItem[]) {
  const unreadable = !!from?.waitingUnreadable;
  if (!from?.waiting && !unreadable) return;
  const sent = from.waiting ?? [],
    rows = shown ? [...shown, ...sent.filter((w) => !shown.some((x) => x.key === w.key))] : sent;
  return rows.length || unreadable ? { rows, unreadable } : undefined;
}
// What still can be cleared, and as how many things. `codex`: the rows as the open list shows them,
// `marked`: those that were cleared in it.
export function clearable(
  rooms: Room[],
  results: Ticket[],
  codex: WaitingItem[],
  cleared?: Cleared,
  marked?: Set<string>,
): Cleared {
  // The list of results answers a tap at once, the sessions follow a moment later.
  const open = rooms.filter(
      (r) => asks(r) && !cleared?.asked.some((q) => q.room === r.id && q.at === r.askedAt),
    ),
    fresh = results.filter((t) => t.unread),
    carried = open.map((r) => askingTicket(r, results)),
    keys = codex.filter((w) => !w.seen && !marked?.has(w.key)).map((w) => w.key);
  return {
    tasks: fresh.map((t) => t.id),
    asked: open.map((r) => ({ room: r.id, at: r.askedAt ?? 0 })),
    // One message takes 32. A list sent by a computer has twelve at most.
    keys: keys.slice(0, 32),
    count: open.length + fresh.filter((t) => !carried.includes(t)).length + keys.length,
  };
}
// One message for each side, and none for a side that has nothing. `value: false` takes it back.
export async function clearAll(
  { tasks, asked, keys }: Cleared,
  value: boolean,
  o: { manage: (c: Organize) => Promise<boolean>; saw: (keys: string[], seen: boolean) => Promise<boolean> },
) {
  // Codex first: its rows stay in the open list, so a tap can say it again when the other half fails.
  // The results of OMP leave the list with the answer, and with them the way back.
  if (keys.length && !(await o.saw(keys, value))) return false;
  return !(tasks.length || asked.length) || o.manage({ kind: "caughtUp", tasks, asked, value });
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
  seen: ReturnType<typeof seenRows>;
  note: (text: string) => void;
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
    cleared: Cleared | undefined,
    attempt: AbortController | undefined;
  // The rows of Codex as they were when the list was opened, and those cleared in it since.
  let held: WaitingItem[] | undefined;
  const marked = new Set<string>();
  // A tap that did not get through as a whole, as far as this page knows. The next one says its rows of
  // Codex again, also when the list was drawn anew in between, as it is after a line that broke.
  let half: Cleared | undefined;
  // The rows hold still for an owner who taps, scrolls or types here or has just come back, and while
  // "undo" is on offer. A list that nobody has touched for a minute follows the computer: otherwise one
  // session would leave a row for each of its replies. `stands`: where the list was last put or left. A
  // drawing that moves it is no scroll of the owner's.
  let touched = 0,
    stands = 0;
  const touch = () => void (touched = Date.now());
  // The row that an alert was about. It may stand below all there is to do for OMP, so the list opens at
  // it, and it stays in its place until the owner moves something himself: what the next answer puts above
  // it would push it out of sight. `located`: it is marked for a moment, as a message that was looked up.
  let sought = "",
    located = "",
    locating = 0;
  const idle = () => !cleared && !half?.keys.length && Date.now() - touched > 60_000;
  const settle = () => {
    const row = sought && past.querySelector(`[data-waiting="${sought}"]`);
    if (row) sheet.scrollTop += toMiddle(row.getBoundingClientRect(), sheet.getBoundingClientRect());
    stands = sheet.scrollTop;
  };
  const byHand = () => {
    touch();
    sought = "";
  };
  // Keys go to the page itself when the row that had the focus was drawn anew.
  for (const what of ["pointerdown", "wheel", "keydown"])
    window.addEventListener(what, byHand, { capture: true, passive: true });
  sheet.addEventListener(
    "scroll",
    () => {
      if (sheet.scrollTop === stands) return;
      byHand();
      settle();
    },
    { passive: true },
  );
  const host = activeSite && (siteName(activeSite) || new URL(activeSite).hostname);
  const entitled = () => !!o.catalog().client?.control && o.online() && (o.catalog().version ?? 0) >= 14;
  const permitted = () => entitled() && o.visible();
  const tasks = () => o.catalog().library?.completed ?? [];
  function renew() {
    held = undefined;
    sought = "";
    marked.clear();
  }
  function clean() {
    renew();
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
  function codexRow(w: WaitingItem) {
    const row = el("button", "jobEntry inboxLine codexRow"),
      mark = el("i", "inboxIcon"),
      label = el("span", "jobLabel"),
      time = el("time", "inboxTime", waited(Date.now() - w.at));
    row.type = "button";
    row.dataset.waiting = w.key;
    row.dataset.kind = w.state === "question" ? "waiting" : w.state;
    row.dataset.seen = String(w.seen);
    if (!w.seen && !activeSite) row.dataset.unseen = w.key;
    row.classList.toggle("located", w.key === located);
    time.dataset.since = String(w.at);
    mark.append(glyph(waitingIcon(w)));
    label.append(el("strong", "", w.name || "Codex"), time, el("small", "", waitingWords(w)), ...seenWord(w));
    row.append(mark, label);
    row.onclick = () => o.note(answerAt(host, w.state));
    return row;
  }
  function header(parent: HTMLElement, name: string, count?: number, id?: string) {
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
    if (count !== undefined) h.append(el("small", "", String(count)));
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
  function clearance(rooms: Room[], results: Ticket[], codex: WaitingItem[]) {
    const known = o.catalog().library;
    let all = clearable(rooms, results, o.seen.can() ? codex : [], cleared, marked);
    if (!o.demo && (o.catalog().version ?? 0) < able.everyone) return;
    // Or it did get through, and only an answer was lost: nothing of it is new any more. Then it stands,
    // and the way back is open for all of it.
    if (
      half &&
      !cleared &&
      !half.tasks.some((id) => all.tasks.includes(id)) &&
      !half.asked.some((q) => all.asked.some((x) => x.room === q.room && x.at === q.at)) &&
      // No row of Codex is new either while the computer cannot read it, or has not looked since it started.
      (!half.keys.length || (known?.waiting && !known.waitingUnreadable)) &&
      !known?.waiting?.some((w) => !w.seen && half!.keys.includes(w.key))
    ) {
      for (const key of half.keys) marked.add(key);
      cleared = half;
      half = undefined;
      all = clearable(rooms, results, o.seen.can() ? codex : [], cleared, marked);
    }
    if (half && !cleared) {
      const more = half.keys.filter((key) => !all.keys.includes(key));
      all.keys.push(...more);
      all.count += more.length;
    }
    if (all.count && !(half && cleared)) cleared = undefined;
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
      const value = !cleared,
        what = cleared ?? all;
      const ok = await clearAll(what, value, { manage: o.manage, saw: o.seen.send });
      half = ok ? undefined : what;
      if (ok) {
        for (const key of what.keys) value ? marked.add(key) : marked.delete(key);
        // They may have turned grey in the meantime: the owner was away from the page and came back. One
        // that the menu had shown before is seen all the same, and the answer says so.
        if (!value) {
          const as = new Map(o.catalog().library?.waiting?.map((w) => [w.key, w.seen]));
          held = held?.map((w) => (what.keys.includes(w.key) ? { ...w, seen: as.get(w.key) ?? false } : w));
        }
        cleared = value ? what : undefined;
      } else {
        if (permitted()) o.note(msg("未能保存，请重新连接后核对。"));
        if (button.isConnected) button.disabled = false;
      }
      if (ok && permitted()) o.refresh();
    };
    return box;
  }
  function draw() {
    if (!permitted() || mode === "all") return;
    askHints();
    const top = sheet.scrollTop,
      focus = document.activeElement as HTMLElement | null;
    const prior =
      focus?.dataset.room || focus?.dataset.ticket || focus?.dataset.reviewId || focus?.dataset.waiting;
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
      if (idle()) renew();
      const codex = codexGroup(o.catalog().library, held);
      held = codex?.rows;
      const clear = clearance(rooms, results, codex?.rows ?? []);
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
      if (codex) {
        header(past, "Codex", codex.rows.length || undefined);
        past.append(...codex.rows.map(codexRow));
        // Below the rows, so that it moves none of them.
        if (codex.unreadable) past.append(unreadableLine("file-note", host));
      }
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
      Array.from(
        sheet.querySelectorAll<HTMLElement>("[data-room],[data-ticket],[data-review-id],[data-waiting]"),
      )
        .find(
          (x) =>
            (focus?.dataset.reviewId
              ? x.dataset.reviewId
              : x.dataset.room || x.dataset.ticket || x.dataset.waiting) === prior,
        )
        ?.focus({ preventScroll: true });
    sheet.scrollTop = top;
    settle();
    o.inboxLayout();
    o.seen.watch();
  }
  function reset() {
    clean();
    digest.reset();
    cleared = half = undefined;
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
      // The list is drawn anew once the computer is back.
      renew();
      o.seen.again();
      modes.hidden = true;
      badge(0);
      return;
    }
    badge(inboxCount(o.rooms(), tasks(), o.catalog().library?.waiting));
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
    if (mode !== which) renew();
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
    settle,
    // The page was out of sight. What it shows next counts as opened again.
    renew() {
      renew();
      touch();
    },
    // Asked once a second while the sheet is open. What the computer said within the minute shows when
    // that is over, also when nothing more comes from there.
    follow() {
      if (!held || !idle() || !permitted()) return;
      if (JSON.stringify(held) !== JSON.stringify(o.catalog().library?.waiting ?? [])) draw();
    },
    enter(initial: InboxMode = "attention", row = "") {
      renew();
      touch();
      o.seen.again();
      half = undefined;
      mode = initial;
      sought = located = row;
      clearTimeout(locating);
      if (row)
        locating = window.setTimeout(() => {
          located = "";
          past.querySelector(".located")?.classList.remove("located");
        }, 1700);
      digest.hideBar();
      last = "";
    },
    leave() {
      clean();
      digest.clear();
      cleared = half = undefined;
      modes.hidden = true;
      $("inboxTry").hidden = true;
    },
  };
}
