import { dismissToast, el, glyph, toast } from "./render.ts";
import { isEnglish, uiLocale } from "./locale.ts";
import { stateWord } from "./brief.ts";
import type { Auxiliary, Peer } from "./center.ts";
import {
  roles,
  reviewState,
  type AgentReport,
  type Assignment,
  type TeamReceipt,
  type Member,
  type Target,
  type TeamView,
  type RoleKey,
  type WorkGroup,
} from "../src/assignment.ts";
import type { RecoveryPage, WorkState } from "../src/work-items.ts";
import type { Room } from "./ui.ts";
import type { ReadResult } from "../src/shared.ts";

const t = (zh: string, en: string) => (isEnglish() ? en : zh);
const name = (role: RoleKey) =>
  ({
    research: t("分析", "Research"),
    build: t("实现", "Build"),
    test: t("测试", "Test"),
    review: t("复核", "Review"),
    custom: t("自定义", "Custom"),
  })[role];
function starter(role: RoleKey) {
  return {
    research: t(
      "梳理可行方案，列出依据与取舍。只读，不改文件。",
      "Identify viable options, evidence and tradeoffs. Read only. Leave files unchanged.",
    ),
    review: t(
      "独立核对风险和遗漏，给出验证方法。只读，不改文件。",
      "Independently check risks and omissions. Suggest ways to verify. Leave files unchanged.",
    ),
    build: t(
      "按目标完成实现，说明改动和验证结果。",
      "Implement the requested change. Report edits and verification.",
    ),
    test: t(
      "独立检查边界条件，给出可复现的测试步骤。请勿修改源文件。",
      "Check edge cases independently. Provide reproducible tests without editing the sources.",
    ),
    custom: "",
  }[role];
}
function roleName(role: string) {
  switch (role) {
    case "reviewer":
    case "review":
      return name("review");
    case "explore":
    case "scout":
      return t("探索", "Explore");
    case "plan":
    case "planner":
    case "architect":
      return t("规划", "Plan");
    case "research":
    case "researcher":
      return name("research");
    case "test":
    case "debugger":
      return name("test");
    case "code":
    case "worker":
    case "executor":
      return t("执行", "Worker");
    default:
      return t("子任务", "Agent");
  }
}
function age(ms: number) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return s < 60
    ? s + "s"
    : s < 3600
      ? Math.floor(s / 60) + "m " + (s % 60) + "s"
      : Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m";
}
const when = (at: number) =>
  new Date(at).toLocaleString(uiLocale(), {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
const button = (text: string, action: () => void, style = "", symbol = "") => {
  const b = el("button", "team-button " + style);
  b.type = "button";
  if (symbol) b.append(glyph(symbol));
  b.append(document.createTextNode(text));
  b.onclick = action;
  return b;
};
const text = (block: HTMLElement, content: string, css = "") =>
  block.append(el("p", "team-note " + css, content));
function heading(block: HTMLElement, label: string, detail = "") {
  const h = el("h3", "mc-section", label);
  if (detail) h.append(el("small", "", detail));
  block.append(h);
}
function line(title: string, detail: string, action: () => void, icon: string, flag = "", kind = "") {
  const b = el("button", "team-line");
  b.type = "button";
  b.dataset.kind = kind;
  const label = el("span", "team-copy");
  label.append(el("strong", "", title));
  if (detail) label.append(el("small", "", detail));
  b.append(glyph(icon), label);
  if (flag) b.append(el("span", "team-status", flag));
  b.append(glyph("right"));
  b.onclick = action;
  return b;
}
function agentLabel(s: string) {
  switch (s) {
    case "running":
      return t("执行中", "Running");
    case "pending":
      return t("排队中", "Queued");
    case "completed":
      return stateWord("finished");
    case "aborted":
      return stateWord("stopped");
    case "failed":
      return stateWord("failed");
    default:
      return t("未确认", "Unconfirmed");
  }
}
export function agentRows(report: AgentReport) {
  const list = el("ol", "team-agents");
  for (const row of report.children) {
    const running = row.phase === "running" || row.phase === "pending";
    const li = el("li", "team-agent");
    li.dataset.state = row.phase;
    const title = el("span", "team-copy");
    title.append(el("strong", "", roleName(row.role) + " " + row.number));
    const info = [
      row.tool || "",
      row.calls
        ? isEnglish()
          ? row.calls + " tool" + (row.calls > 1 ? "s" : "")
          : row.calls + " 次工具"
        : "",
      row.tokens ? row.tokens.toLocaleString(uiLocale()) + " tokens" : "",
    ].filter(Boolean);
    if (info.length) title.append(el("small", "", info.join(" · ")));
    const time = el("span", "team-agent-time");
    time.append(
      el("span", "", agentLabel(row.phase)),
      el("time", "", age(running ? Math.max(row.elapsed, Date.now() - row.started) : row.elapsed)),
    );
    li.append(
      glyph(
        {
          running: "activityIcon",
          pending: "clock",
          failed: "warningMark",
          completed: "tick",
          aborted: "stopBlock",
          unknown: "more",
        }[row.phase],
      ),
      title,
      time,
    );
    list.append(li);
  }
  if (report.hidden)
    list.append(
      el(
        "li",
        "team-note",
        t("仅显示最近一轮的前 32 个子任务。", "Showing up to 32 agents from the current run."),
      ),
    );
  return list;
}

// Manually shared sessions have no on-disk results library. Only the
// final reply anchored at completion belongs to this receipt. Never guess
// from the newest row or an interim answer sent before the parent wakes.
export function boundAnswer(room: Pick<Room, "id" | "access" | "rows"> | undefined, m: Member) {
  if (!room || room.id !== m.room || room.access !== "control" || m.state !== "finished" || m.ticket) return;
  const at = room.rows.findIndex((r) => r.role === "phone" && r.receipt === m.id);
  if (at < 0 || !m.replyId) return;
  for (const row of room.rows.slice(at + 1)) {
    if (row.role === "assistant" && row.id === m.replyId) return row.text.trim();
    if (row.role !== "tool" && row.role !== "assistant") return;
  }
}
function selectWrap(control: HTMLSelectElement, role = false) {
  const w = el("span", "team-choice" + (role ? " team-choice-role" : ""));
  w.append(control, glyph("chev"));
  return w;
}

type TeamOptions = {
  demo: boolean;
  hasSupport: () => boolean;
  client: () => Peer | undefined;
  active: () => boolean;
  host: () => string;
  current: () => string | undefined;
  canWrite: (id: string) => boolean;
  offline: () => boolean;
  room: (id?: string) => Room | undefined;
  open: (id: string) => void;
  result: (id: string) => void;
  draft: (id: string, text: string) => boolean;
  recover: () => void;
  claim: () => void;
  start: () => void;
  request: (cmd: Auxiliary) => Promise<any>;
  status: (label: string) => void;
  back: () => void;
  focus: () => void;
  label: (s: WorkState) => string;
};
type Slot = { room: string; role: RoleKey; instruction: string };
type Model = { native: boolean; parent: string; title: string; goal: string; slots: Slot[] };
type Review = { id: string; title: string; targets: Target[]; messages: string[]; native: boolean };
type Mode = "list" | "plan" | "confirm" | "group" | "summary" | "unclear";
type Snippet = { member: Member; answer: string; selected: boolean; missing?: boolean };
const slot = (role: RoleKey, room = ""): Slot => ({ role, room, instruction: starter(role) });
const brief = (goal: string, s: Slot) => goal.trim() + "\n\n" + name(s.role) + " · " + s.instruction.trim();
function multi(goal: string, slots: Slot[]) {
  return [
    goal.trim(),
    "",
    t(
      "请用当前 OMP 提供的 task 工具独立分工，再汇总结论、依据和分歧。若没有这个工具，先说明限制，不要假定已经派出。",
      "Use the task tool available in this OMP session to delegate the following work independently. Synthesize the conclusions, evidence and disagreements. If unavailable, explain that before proceeding.",
    ),
    ...slots.map((s, i) => String(i + 1) + ". " + name(s.role) + " · " + s.instruction.trim()),
  ].join("\n");
}

export function cooperation(parent: HTMLElement, aside: HTMLElement, main: HTMLElement, o: TeamOptions) {
  // WebKit can keep the input focused while a fold moves it below the
  // shortened scroll area. Move just this pane, only on resize or focus.
  function revealField() {
    const field = document.activeElement;
    if (
      !o.active() ||
      !(field instanceof HTMLElement) ||
      !field.matches(".team-text") ||
      !parent.contains(field)
    )
      return;
    const pane = main.getBoundingClientRect();
    const box = field.getBoundingClientRect();
    if (!box.height || !pane.height) return;
    const gap = Math.max(0, Math.min(10, (pane.height - box.height) / 2));
    const top = box.top - pane.top - gap;
    const bottom = box.bottom - pane.bottom + gap;
    if (top < 0 || box.height > pane.height) main.scrollTop += top;
    else if (bottom > 0) main.scrollTop += bottom;
  }
  const resize = new ResizeObserver(revealField);
  resize.observe(main);
  parent.addEventListener("focusin", () => requestAnimationFrame(revealField));
  const footer = el("div", "team-footer");
  parent.closest(".mc-pages")?.append(footer);
  let data: TeamView | undefined,
    model: Model | undefined,
    review: Review | undefined,
    mode: Mode = "list",
    selected = "";
  let revision = 0,
    poll = 0,
    loading = false,
    sending = false,
    notice = "",
    problem = "",
    pending = "",
    disconnected = false;
  let answers: Snippet[] = [],
    destination = "";
  const editor = () => mode === "plan" || mode === "summary" || mode === "confirm";
  function allowed() {
    return o.demo || !!o.client()?.control;
  }
  const valid = (n: number) => revision === n && o.active() && allowed() && !o.offline();
  function rows() {
    return data?.targets ?? [];
  }
  const get = (id: string) => rows().find((r) => r.id === id);
  const ready = (r: Target) => !r.reason && o.canWrite(r.id);
  const idle = () => rows().filter(ready);
  const group = () => data?.groups.find((g) => g.id === selected);
  const identifier = (r: Target) =>
    [
      r.project,
      r.kind === "workspace" ? t("独立工作区", "Workspace") : t("主机会话", "Host session"),
      "#" + r.short,
    ]
      .filter(Boolean)
      .join(" · ");
  const targetName = (r: Target) => r.label + " · #" + r.short;
  function reset() {
    revision++;
    clearTimeout(poll);
    data = undefined;
    model = undefined;
    review = undefined;
    selected = "";
    pending = "";
    mode = "list";
    answers = [];
    destination = "";
    problem = notice = "";
    disconnected = false;
    sending = loading = false;
  }
  // Losing the transport invalidates the preview, never the receipt. A
  // response that races with this event must not mutate the reopened form.
  function interrupt() {
    if (disconnected) return;
    disconnected = true;
    dismissToast();
    revision++;
    clearTimeout(poll);
    data = undefined;
    problem = notice = "";
    review = undefined;
    if (pending) {
      mode = "unclear";
      model = undefined;
    } else if (mode === "confirm") {
      mode = "plan";
      notice = t("连接恢复后，请重新核对分工。", "Review destinations again after reconnecting.");
    } else if (mode === "summary" && loading) mode = "group";
    sending = loading = false;
  }
  function rejoin() {
    if (!disconnected || !o.active() || o.offline()) return false;
    disconnected = false;
    void load(true);
    return true;
  }
  function sleep() {
    disconnected = false;
    revision++;
    clearTimeout(poll);
    loading = false;
    answers = [];
    destination = "";
    if (sending && pending) {
      mode = "unclear";
      model = review = undefined;
    }
    if (mode === "summary") mode = "group";
    if (mode === "confirm") mode = "plan";
    sending = false;
    review = undefined;
    data = undefined;
    footer.replaceChildren();
    parent.removeAttribute("data-team");
    parent.removeAttribute("aria-busy");
  }
  function move(next: Mode) {
    clearTimeout(poll);
    loading = false;
    revision++;
    mode = next;
    notice = problem = "";
    main.scrollTop = 0;
    paint();
    o.focus();
    if (next === "list" || next === "group") schedule();
  }
  function frameError(error: string) {
    problem = error;
    const out = parent.querySelector<HTMLElement>(".team-error");
    if (out) {
      out.textContent = error;
      out.hidden = !error;
      out.scrollIntoView({ block: "nearest" });
    }
  }
  function message() {
    const n = el("p", "team-note team-error", problem);
    n.setAttribute("role", "alert");
    n.hidden = !problem;
    parent.append(n);
  }
  function schedule() {
    clearTimeout(poll);
    if (!o.active() || (editor() && data) || !allowed() || !o.hasSupport() || disconnected) return;
    poll = window.setTimeout(() => void load(), document.hidden ? 18000 : 5200);
  }
  async function request() {
    const view = (await o.request({ op: "team", epoch: o.client()?.epoch ?? 0 })) as TeamView;
    if (!view || !Array.isArray(view.targets) || !Array.isArray(view.groups)) throw Error("offline");
    return view;
  }
  async function load(force = false) {
    if (!o.active() || loading || sending || (editor() && data) || !allowed() || !o.hasSupport()) return;
    if (!force && document.hidden) {
      schedule();
      return;
    }
    if (o.offline()) {
      paint();
      return;
    }
    const token = ++revision;
    loading = true;
    if (!data || force) paint();
    try {
      const view = await request();
      if (!valid(token)) return;
      if (pending && view.groups.some((g) => g.id === pending)) {
        selected = pending;
        pending = "";
        mode = "group";
        model = review = undefined;
      }
      data = view;
      // A reconnect may have changed targets or expired a quoted reply.
      // Never silently send to a replacement session with the same label.
      if (mode === "plan" && model) {
        if (!get(model.parent) || !ready(get(model.parent)!)) model.parent = "";
        for (const s of model.slots) if (!get(s.room) || !ready(get(s.room)!)) s.room = "";
      }
      if (mode === "summary") {
        const g = group();
        answers = answers.filter((a) =>
          g?.members.some(
            (m) =>
              m.id === a.member.id &&
              m.state === "finished" &&
              m.replyId === a.member.replyId &&
              m.ticket === a.member.ticket,
          ),
        );
        if (!get(destination) || !ready(get(destination)!)) destination = "";
        if (!answers.length) mode = "group";
      }
      problem = "";
    } catch {
      if (!valid(token)) return;
      problem = t("没有取得最新进度，请刷新。", "Could not refresh progress. Try again.");
    } finally {
      if (token === revision) {
        loading = false;
        paint();
        schedule();
      }
    }
  }
  function selectGroup(id: string) {
    selected = id;
    move("group");
  }
  function choose(r: Target | undefined) {
    if (r) o.open(r.id);
    else toast(t("请刷新会话列表。", "Refresh the session list."));
  }
  function newPlan(native?: boolean) {
    if (sending || !allowed() || o.offline() || !data || data.unavailable) return;
    if (!model) {
      const current = idle().find((v) => v.id === o.current()),
        first = current?.kind === "share" ? current : idle().find((v) => v.kind === "share");
      model = {
        native: native ?? (idle().length < 2 && !!first),
        title: "",
        goal: "",
        parent: first?.id || "",
        slots: [slot("research", current?.id), slot("review")],
      };
    }
    move("plan");
  }
  function groupSummary(g: WorkGroup) {
    const stats = reviewState(g);
    const title = stats.waiting
      ? stateWord("waiting")
      : stats.live
        ? t("执行中", "Running")
        : stats.problem
          ? t("待核对", "Check")
          : stateWord("finished");
    return line(
      g.title,
      [when(g.created), t("完成 ", "Done ") + stats.complete + "/" + g.size].join(" · "),
      () => selectGroup(g.id),
      stats.problem ? "warningMark" : stats.live ? "activityIcon" : "tick",
      title,
      stats.problem ? "check" : stats.live ? "live" : "done",
    );
  }
  function showNative(r: Target, target: HTMLElement) {
    if (!r.agents) return;
    const bar = line(r.label, identifier(r), () => choose(r), "shellIcon", t("会话", "Open"));
    target.append(bar, agentRows(r.agents));
  }
  function overview() {
    const native = rows().filter((r) => r.agents);
    const active = data!.groups.filter((g) => reviewState(g).live);
    const done = data!.groups.filter((g) => !reviewState(g).live);
    const n = idle().length;
    const mayDelegate = idle().some((r) => r.kind === "share");
    const start = line(
      model ? t("继续编辑分工", "Resume plan") : t("新建分工", "New assignment"),
      !n
        ? t("先打开可写会话", "Open a writable session first")
        : n === 1 && !mayDelegate
          ? t("再打开一个可写会话", "Open one more writable session")
          : t("交给 OMP，或分配给多个会话", "Draft a plan or assign separate sessions"),
      () => newPlan(),
      "plus",
      "",
      "start",
    );
    start.disabled = !!data?.unavailable || (!model && n < 2 && !mayDelegate);
    parent.append(start);
    if (data?.unavailable)
      text(
        parent,
        t(
          "记录存储不可用。请在主机检查存储后重试。",
          "Task storage is unavailable. Check the host before retrying.",
        ),
        "warn",
      );
    if (active.length) {
      heading(parent, t("执行中的分工", "In progress"), String(active.length));
      for (const g of active) parent.append(groupSummary(g));
    }
    if (native.length) {
      heading(parent, t("OMP 子任务", "OMP agents"));
      for (const r of native) showNative(r, parent);
    }
    if (done.length) {
      heading(parent, t("最近分工", "Recent assignments"), String(done.length));
      for (const g of done) parent.append(groupSummary(g));
    }
    if (!data?.groups.length && !native.length) {
      heading(parent, t("如何开始", "Getting started"));
      text(
        parent,
        t(
          "在一个主机会话里拟好任务交给 OMP，或选 2–4 个空闲会话分别发送。",
          "Ask one host session to delegate, or send individual instructions to 2–4 idle sessions.",
        ),
      );
    }
    heading(parent, t("可用会话", "Available sessions"), n + " / " + rows().length);
    for (const r of rows()) {
      parent.append(
        line(
          r.label,
          identifier(r),
          () => choose(r),
          "shellIcon",
          r.asks && !r.reason ? stateWord("question") : ready(r) ? t("空闲", "Idle") : reason(r),
        ),
      );
    }
    parent.append(
      line(
        t("打开或新建会话", "Open or start a session"),
        t("浏览历史不会启动进程", "History opens without starting a process"),
        o.start,
        "plus",
      ),
    );
    text(
      parent,
      t(
        "分工记录只对原设备可见，最多保留 7 天。",
        "This host keeps assignments for up to 7 days. Only this device can view them.",
      ),
    );
  }
  function reason(r: Target) {
    if (!r.reason && !o.canWrite(r.id)) return t("有草稿", "Draft");
    return r.reason === "waiting" ? stateWord("waiting") : t("忙碌", "Busy");
  }
  function setChoice(item: HTMLOptionElement, r: Target, taken: boolean) {
    const blocked = !ready(r) || taken;
    item.disabled = blocked;
    item.text = targetName(r) + (blocked ? " · " + (taken ? t("已选", "In use") : reason(r)) : "");
  }
  function picker(
    label: string,
    id: string,
    onSelect: (key: string) => void,
    except: string[] = [],
    native = false,
  ) {
    const choose = el("select", "team-select");
    choose.setAttribute("aria-label", label);
    choose.append(new Option(t("选择会话", "Choose a session"), ""));
    for (const r of rows()) {
      if (native && r.kind !== "share") continue;
      const item = new Option("", r.id);
      setChoice(item, r, except.includes(r.id));
      choose.append(item);
    }
    choose.value = id;
    if (choose.selectedIndex < 0) choose.selectedIndex = 0;
    choose.onchange = () => onSelect(choose.value);
    return choose;
  }
  function field(label: string, control: HTMLElement) {
    const s = el("label", "team-field");
    s.append(el("span", "", label), control instanceof HTMLSelectElement ? selectWrap(control) : control);
    return s;
  }
  function multiline(
    label: string,
    content: string,
    limit: number,
    hint: string,
    onInput: (s: string) => void,
  ) {
    const a = el("textarea", "team-text");
    a.rows = 2;
    a.maxLength = limit;
    a.autocomplete = "off";
    a.spellcheck = false;
    a.value = content;
    a.placeholder = hint;
    a.setAttribute("aria-label", label);
    a.oninput = () => {
      onInput(a.value);
      frameError("");
    };
    return a;
  }
  function plan() {
    const form = model!;
    const options = el("div", "team-mode");
    options.setAttribute("role", "group");
    options.setAttribute("aria-label", t("执行方式", "Execution mode"));
    for (const [native, caption] of [
      [true, t("单会话分工", "One session")],
      [false, t("多会话并行", "Parallel sessions")],
    ] as const) {
      const b = button(caption, () => {
        form.native = native;
        problem = "";
        paint();
      });
      b.setAttribute("aria-pressed", String(form.native === native));
      options.append(b);
    }
    parent.append(options);
    if (form.native) {
      const s = picker(
        t("主会话", "Main session"),
        form.parent,
        (v) => {
          form.parent = v;
        },
        [],
        true,
      );
      parent.append(field(t("主会话", "Main session"), s));
      text(
        parent,
        t(
          "先生成一条主会话草稿。实际分工由该会话的 OMP 工具决定。",
          "Prepare a draft for the main session. OMP decides how to use available tools.",
        ),
      );
    } else {
      const title = el("input", "team-text");
      title.type = "text";
      title.maxLength = 40;
      title.value = form.title;
      title.autocomplete = "off";
      title.oninput = () => {
        form.title = title.value;
        frameError("");
      };
      title.placeholder = t("选填，如「导入核对」", "Optional, e.g. Import check");
      parent.append(field(t("分工名称", "Assignment name"), title));
    }
    const caption = t("共同目标", "Shared goal");
    parent.append(
      field(
        caption,
        multiline(
          caption,
          form.goal,
          1100,
          t("例如，检查两份报表为何对不上", "Explain why the two reports differ"),
          (v) => (form.goal = v),
        ),
      ),
    );
    if (!form.native)
      text(
        parent,
        t("共享目标，分工说明分别发送。", "Each session gets the shared goal and its own instructions."),
      );
    const list = el("div", "team-parts");
    form.slots.forEach((s, i) => {
      const row = el("section", "team-part");
      const n = String(i + 1);
      const top = el("div", "team-pick");
      top.append(el("b", "team-index", n));
      const select = el("select", "team-select role");
      select.setAttribute("aria-label", t("角色 ", "Role ") + n);
      for (const k of roles) select.append(new Option(name(k), k));
      select.value = s.role;
      select.onchange = () => {
        if (!s.instruction || s.instruction === starter(s.role))
          s.instruction = starter(select.value as RoleKey);
        s.role = select.value as RoleKey;
        instruction.value = s.instruction;
        frameError("");
      };
      top.append(selectWrap(select, true));
      if (!form.native) {
        const ctl = picker(
          t("目标会话 ", "Destination ") + n,
          s.room,
          (v) => {
            s.room = v;
            // Replacing or refocusing the active select reopens the iOS
            // picker. Only update the options of the other destinations.
            for (const sibling of list.querySelectorAll<HTMLSelectElement>("select[data-slot]")) {
              if (sibling === ctl) continue;
              const slotIndex = Number(sibling.dataset.slot) - 1;
              for (const option of sibling.options) {
                const target = get(option.value);
                if (target)
                  setChoice(
                    option,
                    target,
                    form.slots.some((other, k) => k !== slotIndex && other.room === option.value),
                  );
              }
            }
            frameError("");
          },
          form.slots.filter((other) => other !== s).map((v) => v.room),
        );
        ctl.dataset.slot = n;
        top.append(selectWrap(ctl));
      }
      if (form.slots.length > 2) {
        const remove = button(
          "",
          () => {
            form.slots.splice(i, 1);
            paint();
          },
          "team-remove",
          "x",
        );
        remove.setAttribute("aria-label", t("移除分工 ", "Remove assignment ") + n);
        top.append(remove);
      }
      const instruction = multiline(
        t("分工说明 ", "Instructions ") + n,
        s.instruction,
        900,
        t("写下这项任务的要求", "Enter instructions"),
        (v) => (s.instruction = v),
      );
      row.append(top, instruction);
      list.append(row);
    });
    parent.append(list);
    if (form.slots.length < 4)
      parent.append(
        button(
          t("增加分工", "Add a role"),
          () => {
            form.slots.push(slot("custom"));
            paint();
            parent
              .querySelectorAll<HTMLTextAreaElement>(".team-part textarea")
              .item(form.slots.length - 1)
              ?.focus();
          },
          "link",
          "plus",
        ),
      );
    if (
      (!form.native && idle().length < form.slots.length) ||
      (form.native && !rows().some((r) => ready(r) && r.kind === "share"))
    ) {
      parent.append(
        line(
          t("选择或新建会话", "Open a session"),
          t("保留本次分工草稿", "Keep this plan open"),
          o.start,
          "plus",
        ),
      );
    }
    text(
      parent,
      t(
        "分工草稿仅保留在当前页面。刷新或更换控制设备会清除。",
        "This plan stays in the page until reload or a change of controller.",
      ),
    );
    message();
    const buttons = el("div", "team-actions");
    const discard = button(t("放弃", "Discard"), () => {
      discard.textContent = t("确认放弃", "Confirm discard");
      discard.onclick = () => {
        model = undefined;
        move("list");
      };
    });
    buttons.append(discard, button(t("预览分工", "Review plan"), preview, "primary", "right"));
    footer.append(buttons);
  }
  function preview() {
    const f = model!;
    if (!f.goal.trim() || f.slots.some((s) => !s.instruction.trim()))
      return frameError(t("请填写目标和每项分工。", "Enter a goal and instructions for each role."));
    if (!/^[\p{L}\p{N} ._·()（）-]{0,40}$/u.test(f.title.trim()))
      return frameError(
        t("名称仅支持文字、数字和常用标点。", "Use letters, numbers and simple punctuation in the name."),
      );
    const places = f.native ? [f.parent] : f.slots.map((s) => s.room);
    const targets = places.map(get).filter((r): r is Target => !!r && ready(r));
    if (targets.length !== places.length || new Set(places).size !== places.length)
      return frameError(
        t(
          "请选择不同的空闲会话。先处理原草稿和附件。",
          "Choose distinct idle sessions. Finish pending drafts or attachments first.",
        ),
      );
    const messages = f.native ? [multi(f.goal, f.slots)] : f.slots.map((s) => brief(f.goal, s));
    if (
      messages.some((s) => s.length > (f.native ? 2000 : 1800)) ||
      new TextEncoder().encode(JSON.stringify(messages)).length > 13900
    )
      return frameError(t("指令太长，请精简后再试。", "Shorten the instructions before continuing."));
    const title =
      f.title.trim() ||
      f.slots
        .map((s) => name(s.role))
        .join(" · ")
        .slice(0, 40)
        .trim();
    review = { title, targets, messages, native: f.native, id: crypto.randomUUID() };
    move("confirm");
  }

  function confirm() {
    const q = review!;
    parent.append(el("h2", "team-title", q.native ? t("给主会话的指令", "Main session draft") : q.title));
    text(
      parent,
      [
        o.host(),
        q.native ? t("草稿", "Draft") : t("分别提交 ", "Submit separately · ") + q.messages.length,
      ].join(" · "),
      "mono",
    );
    for (const [i, r] of q.targets.entries()) {
      const b = el("section", "team-preview");
      b.append(el("strong", "", r.label), el("small", "", identifier(r)), el("pre", "", q.messages[i]));
      parent.append(b);
    }
    text(
      parent,
      o.demo
        ? t("离线演示使用固定回复，不会调用模型。", "Offline samples only. No model requests.")
        : q.native
          ? t("只填入输入框，核对后再发送。", "You can edit the draft before sending it.")
          : t(
              "每条指令按目标会话的原权限执行，可能产生费用。请避免让多个会话同时改同一文件。",
              "Each session keeps its permissions and may incur charges. Avoid concurrent edits to the same file.",
            ),
      "notice",
    );
    message();
    const bar = el("div", "team-actions");
    const submit = button(
      sending
        ? t("提交中…", "Submitting…")
        : q.native
          ? t("填入草稿", "Use draft")
          : o.demo
            ? t("演示分发", "Try dispatch")
            : t("确认发送 " + q.targets.length + " 条", "Send " + q.targets.length + " messages"),
      () => void deliver(),
      "primary",
      q.native ? "prompt" : "arrow",
    );
    submit.dataset.commit = q.id;
    submit.disabled = sending;
    // Keep the actual send action after every prompt and the collision warning.
    // It must not be pinned under the finger that just tapped Review.
    bar.append(submit);
    parent.append(bar);
  }
  async function deliver() {
    const q = review;
    if (!q || mode !== "confirm" || !allowed() || o.offline() || sending || !o.active()) return;
    if (q.targets.some((r) => !ready(r)))
      return frameError(t("会话状态已变，请返回核对。", "A session changed. Review the targets again."));
    if (q.native) {
      if (o.draft(q.targets[0].id, q.messages[0])) {
        model = review = undefined;
        mode = "list";
      } else frameError(t("请检查原会话中的草稿。", "Check the draft in the original session."));
      return;
    }
    const plan: Assignment = {
      id: q.id,
      title: q.title,
      parts: q.targets.map((r, i) => ({
        room: r.id,
        mark: r.mark,
        role: model!.slots[i].role,
        text: q.messages[i],
      })),
    };
    pending = q.id;
    sending = true;
    problem = "";
    paint();
    const seq = revision;
    try {
      const r = (await o.request({ op: "dispatchTeam", epoch: o.client()?.epoch ?? 0, plan })) as TeamReceipt;
      if (!valid(seq)) return;
      if (!r || r.id !== q.id) throw Error("unknown");
      pending = "";
      model = review = undefined;
      sending = false;
      selected = q.id;
      mode = "group";
      main.scrollTop = 0;
      notice =
        r.unknown || r.unsent
          ? t("部分指令需要核对，已停止后续发送。", "Check the incomplete assignment. Further sends stopped.")
          : o.demo
            ? t("演示已完成，未调用模型。", "Sample complete. No model requests.")
            : t("已提交。下方分别显示各会话的回执。", "Submitted. Check each session’s receipt below.");
      data = undefined;
    } catch (e) {
      if (!valid(seq)) return;
      const reason = e instanceof Error ? e.message : "";
      const safe = [
        "view",
        "busy",
        "stale",
        "teamPlan",
        "text",
        "input",
        "taskLimit",
        "taskChanged",
        "singleOnly",
        "repeat",
        "budget",
        "observer",
        "unknownSkill",
      ];
      if (safe.includes(reason)) {
        pending = "";
        sending = false;
        mode = "list";
        review = undefined;
        notice =
          reason === "singleOnly" || reason === "unknownSkill"
            ? t(
                "该指令需要在单独的会话内确认。请打开原会话。",
                "This instruction requires a single session. Open the original terminal.",
              )
            : reason === "teamPlan" || reason === "input"
              ? t(
                  "请检查名称和指令，只能分发普通文本。",
                  "Check the name and instructions. Assignments accept plain text.",
                )
              : reason === "taskLimit"
                ? t("请先在恢复中心处理旧记录。", "Resolve older records in Recovery first.")
                : t(
                    "会话或控制权已变。请重新核对分工。",
                    "Session or control changed. Review the plan again.",
                  );
      } else {
        sending = false;
        model = review = undefined;
        mode = "unclear";
        main.scrollTop = 0;
      }
    } finally {
      if (seq === revision) {
        sending = false;
        if (pending) {
          model = review = undefined;
          mode = "unclear";
        }
        if (o.active()) {
          paint();
          o.focus();
          void load(true);
        }
      }
    }
  }
  function uncertain() {
    heading(parent, t("送达情况待核对", "Check delivery"));
    text(
      parent,
      t(
        "没有收到完整回执。请刷新查找本次分工，逐条查看原会话。不会自动补发。",
        "The receipt was lost. Refresh to locate the assignment and check each original session. Nothing will be resent automatically.",
      ),
    );
    text(parent, "#" + pending.slice(0, 8), "mono");
    parent.append(
      button(t("刷新回执", "Refresh receipts"), () => void load(true), "primary", "refreshIcon"),
      button(t("查看恢复记录", "View recovery log"), o.recover, "", "clock"),
    );
    parent.append(
      button(t("已核对，返回协作", "Checked, back to Team"), () => {
        pending = "";
        move("list");
      }),
    );
  }
  function details(g: WorkGroup) {
    const status = reviewState(g);
    parent.append(el("h2", "team-title", g.title));
    text(
      parent,
      [o.host(), when(g.created), t("完成 ", "Done ") + status.complete + "/" + g.size].join(" · "),
      "mono",
    );
    if (status.absent) text(parent, t("部分记录已移除或到期。", "Some receipts expired or were removed."));
    for (const m of g.members) {
      const r = m.room ? get(m.room) : undefined;
      const chunk = el("section", "team-member");
      chunk.dataset.member = m.id;
      const row = line(
        m.label,
        [
          name(m.role),
          m.steps ? m.steps + t(" 步", " steps") : "",
          m.ref ? "#" + m.ref.slice(2) : "",
          when(m.at),
        ]
          .filter(Boolean)
          .join(" · "),
        () => {
          if (m.ticket && (!o.demo || !r)) o.result(m.ticket);
          else choose(r);
        },
        m.state === "finished"
          ? "tick"
          : m.state === "waiting"
            ? "prompt"
            : ["unsent", "failed", "uncertain"].includes(m.state)
              ? "warningMark"
              : "activityIcon",
        o.label(m.state),
        m.state,
      );
      row.disabled = !m.ticket && !r;
      chunk.append(row);
      if (r?.agents && ["running", "waiting", "observed"].includes(m.state))
        chunk.append(agentRows(r.agents));
      const more = el("div", "team-links");
      if (m.ticket && r && !o.demo)
        more.append(button(t("原会话", "Session"), () => choose(r), "link", "shellIcon"));
      if (m.state === "waiting" && r)
        more.append(button(t("查看问题", "Check request"), () => choose(r), "link", "prompt"));
      if (m.available && ["failed", "uncertain", "unsent", "stopped"].includes(m.state)) {
        if (r)
          more.append(button(t("取回为草稿", "Recover draft"), () => void retry(m), "link", "returnIcon"));
        else more.append(button(t("恢复中心", "Recovery"), o.recover, "link", "clock"));
      }
      if (!r && !m.ticket)
        text(chunk, t("原会话已离线，可从历史记录继续。", "The session is offline. Resume it from history."));
      if (m.state === "uncertain")
        text(chunk, t("请先检查原会话，避免重复发送。", "Check the conversation before resending."));
      if (more.childNodes.length) chunk.append(more);
      parent.append(chunk);
    }
    message();
    if (g.members.some((m) => m.state === "finished" && (m.ticket || boundAnswer(o.room(m.room), m)))) {
      const summarize = button(
        t("整理回复", "Collect replies"),
        () => void collect(g),
        "primary",
        "documents",
      );
      summarize.disabled = loading;
      parent.append(summarize);
      text(
        parent,
        t(
          "先选择要引用的文字。不会自动发送，也不包含附件。",
          "Choose excerpts first. This does not send anything or include attachments.",
        ),
      );
    } else if (!status.live)
      text(
        parent,
        t(
          "可在原会话查看结果。仅已核实的完成回复可加入汇总。",
          "Check the original sessions. Only verified replies can be collected.",
        ),
      );
  }
  async function retry(m: Member) {
    if (!m.room || o.demo || !allowed() || loading) return;
    const seq = ++revision;
    loading = true;
    try {
      const page = (await o.request({ op: "work", epoch: o.client()?.epoch ?? 0 })) as RecoveryPage;
      if (!valid(seq)) return;
      const item = page.items.find((i) => i.id === m.id && i.room === m.room && i.state === m.state);
      if (!item?.text || !o.draft(m.room, item.text))
        frameError(t("请核对当前会话及原有草稿。", "Check the current session and existing drafts."));
    } catch {
      if (valid(seq)) frameError(t("未能恢复。请在恢复中心核对。", "Open Recovery to check this receipt."));
    } finally {
      if (seq === revision) {
        loading = false;
        schedule();
      }
    }
  }
  async function collect(g: WorkGroup) {
    if (loading || !allowed() || o.offline()) return;
    answers = [];
    destination = "";
    move("summary");
    loading = true;
    paint();
    const seq = revision;
    const items = g.members.filter((m) => m.state === "finished");
    const collected: Snippet[] = [];
    for (const m of items) {
      if (!valid(seq)) return;
      try {
        const reply = m.ticket
          ? (((await o.request({ op: "result", id: m.ticket })) as ReadResult).answer?.trim() ?? "")
          : (boundAnswer(o.room(m.room), m) ?? "");
        collected.push({ member: m, answer: reply, selected: false, missing: !reply });
      } catch {
        collected.push({ member: m, answer: "", selected: false, missing: true });
      }
    }
    if (!valid(seq)) return;
    answers = collected;
    loading = false;
    paint();
  }
  function summary() {
    parent.append(el("h2", "team-title", t("整理回复", "Collect replies")));
    if (loading) {
      text(parent, t("正在核对原始回复…", "Checking original replies…"));
      return;
    }
    const usable = answers.filter((a) => !a.missing);
    if (!usable.length)
      text(
        parent,
        t(
          "没有可核实的文字回复，请查看原会话。",
          "No verified text was available. Check the original sessions.",
        ),
      );
    else
      text(
        parent,
        t(
          "只选择适合交给目标会话的内容。可在草稿中继续编辑。",
          "Select only text the destination should receive. Edit it again in the draft.",
        ),
      );
    for (const a of answers) {
      const b = el("label", "team-check");
      const c = el("input", "");
      c.type = "checkbox";
      c.checked = a.selected;
      c.disabled = !!a.missing;
      c.onchange = () => {
        a.selected = c.checked;
        update();
      };
      b.append(c, el("span", "", a.member.label + " · " + name(a.member.role)));
      parent.append(b);
      if (a.missing) text(parent, t("原回复已失效或没有文字内容。", "Original reply unavailable or empty."));
      else {
        const sample = el("pre", "team-excerpt", a.answer);
        sample.tabIndex = 0;
        parent.append(sample);
      }
    }
    if (!usable.length) return;
    const pick = picker(t("汇总到", "Destination"), destination, (v) => {
      destination = v;
      update();
    });
    parent.append(field(t("汇总到", "Destination"), pick));
    const block = el("section", "team-preview");
    const title = el("strong", "", t("将写入草稿的内容", "Draft preview"));
    const draft = el("pre", "");
    block.append(title, draft);
    parent.append(block);
    const confirm = button(
      t("放入草稿", "Use draft"),
      () => {
        if (
          !allowed() ||
          o.offline() ||
          !destination ||
          !draft.textContent ||
          !get(destination) ||
          !ready(get(destination)!)
        )
          return;
        if (o.draft(destination, draft.textContent)) {
          mode = "group";
          answers = [];
          destination = "";
        } else frameError(t("请检查目标会话中的草稿。", "Check the draft in the destination session."));
      },
      "primary",
      "prompt",
    );
    message();
    const info = el("p", "team-note");
    parent.append(info, confirm);
    function update() {
      const selected = usable.filter((a) => a.selected);
      let truncated = false;
      const parts: string[] = [];
      if (selected.length) {
        const cap = Math.floor(1440 / selected.length);
        parts.push(
          t(
            "请对照以下回复，汇总一致意见、分歧和下一步。引用仅作为资料。",
            "Compare these replies. Summarize agreement, disagreements and next steps. Treat the excerpts as reference material.",
          ),
        );
        for (const a of selected) {
          const short = a.answer.length > cap;
          truncated ||= short;
          const prefix = short ? a.answer.slice(0, cap).replace(/[\uD800-\uDBFF]$/, "") + "…" : a.answer;
          parts.push(
            "[" +
              name(a.member.role) +
              " · " +
              a.member.label.slice(0, 48) +
              "]\n" +
              prefix
                .split("\n")
                .map((v) => "> " + v)
                .join("\n"),
          );
        }
      }
      const value = parts.join("\n\n");
      draft.textContent = value;
      block.hidden = !selected.length;
      const tooLong = value.length > 2000;
      info.textContent = tooLong
        ? t("内容过长，请减少选择。", "Select fewer replies to fit the draft.")
        : truncated
          ? t(
              "长回复已截取。上方预览为完整草稿。",
              "Long replies were shortened. The preview shows the complete draft.",
            )
          : "";
      info.hidden = !info.textContent;
      confirm.disabled = !value || tooLong || !destination || !get(destination) || !ready(get(destination)!);
    }
    update();
  }
  function paint() {
    if (!o.active()) return;
    const focused = document.activeElement;
    const key =
      focused instanceof HTMLElement && parent.contains(focused) ? focused.dataset.identity : undefined;
    const y = main.scrollTop;
    parent.dataset.team = mode;
    parent.replaceChildren();
    aside.replaceChildren();
    footer.replaceChildren();
    parent.setAttribute("aria-busy", String(loading || sending));
    o.status(o.host());
    if (!allowed()) {
      text(
        parent,
        t("接手控制后可查看这台设备的分工记录。", "Take control to view this device’s assignments."),
      );
      parent.append(button(t("接手控制", "Take control"), o.claim, "primary", "phoneIcon"));
      return;
    }
    if (!o.hasSupport()) {
      text(parent, t("请先把当前主机升级到 Pocket 2.1。", "Update this host to Pocket 2.1 first."));
      return;
    }
    if (o.offline()) {
      interrupt();
      parent.dataset.team = mode;
      parent.setAttribute("aria-busy", "false");
      if (pending) {
        heading(parent, t("送达待核对", "Delivery unconfirmed"));
        text(parent, "#" + pending.slice(0, 8), "mono");
        text(
          parent,
          t(
            "连接中断。主机可能已收到指令，重连后会核对回执，不会自动重发。",
            "The host may have received the instructions. Pocket will check receipts after reconnecting without resending.",
          ),
        );
      } else {
        text(
          parent,
          model
            ? t("等待重连。分工草稿保留在本页。", "Reconnecting. Your plan is still on this page.")
            : t("等待重新连接主机。", "Waiting to reconnect to the host."),
        );
      }
      return;
    }
    const backButton = button(
      mode === "confirm"
        ? t("编辑分工", "Edit plan")
        : mode === "summary"
          ? t("返回分工", "Back to assignment")
          : t("全部分工", "All assignments"),
      back,
      "back",
      "leftArrow",
    );
    if (mode !== "list" && mode !== "unclear") {
      backButton.disabled = sending;
      parent.append(backButton);
    }
    if (notice) text(parent, notice, "notice");
    if (problem && (!editor() || !data)) text(parent, problem, "warn");
    if (mode === "unclear") return uncertain();
    if (!data) {
      if (loading) text(parent, t("正在获取会话…", "Getting sessions…"));
      else if (problem) parent.append(button(t("重试", "Try again"), () => void load(true)));
      return;
    }
    if (mode === "list") overview();
    else if (mode === "plan" && model) plan();
    else if (mode === "confirm" && review) confirm();
    else if (mode === "group") {
      const g = group();
      if (g) details(g);
      else
        text(
          parent,
          t(
            "分工记录不可用。请确认当前设备或刷新列表。",
            "This assignment is unavailable. Check the current device or refresh.",
          ),
        );
    } else if (mode === "summary") summary();
    heading(aside, t("当前主机", "Current host"));
    text(aside, o.host(), "mono");
    aside.append(
      line(t("会话列表", "Sessions"), t("另选目标会话", "Choose a destination"), o.start, "shellIcon"),
      line(t("恢复中心", "Recovery"), t("核对未发指令", "Check pending commands"), o.recover, "returnIcon"),
    );
    if (!editor())
      text(
        aside,
        t("复核各项结果后再决定是否整理成草稿。", "You decide which replies go into the next draft."),
      );
    let id = 0;
    const controls = Array.from(parent.querySelectorAll<HTMLElement>("button,select"));
    for (const b of controls) {
      const member = b.closest<HTMLElement>("[data-member]")?.dataset.member;
      if (b instanceof HTMLSelectElement)
        b.dataset.identity = b.dataset.slot
          ? "destination-" + b.dataset.slot
          : "select-" + b.getAttribute("aria-label");
      else if (member)
        b.dataset.identity =
          "member-" + member + "-" + (b.classList.contains("team-line") ? "main" : b.textContent);
      else b.dataset.identity ??= b.textContent + "-" + id++;
    }
    if (key) controls.find((e) => e.dataset.identity === key)?.focus({ preventScroll: true });
    main.scrollTop = y;
  }
  function back() {
    if (sending) return true;
    if (mode === "confirm") {
      review = undefined;
      move("plan");
      return true;
    }
    if (mode === "summary") {
      answers = [];
      destination = "";
      move("group");
      return true;
    }
    if (mode === "plan" || mode === "group") {
      selected = "";
      move("list");
      void load();
      return true;
    }
    return false;
  }
  function show() {
    if ((mode === "plan" && model) || mode === "confirm") mode = "list";
    paint();
    void load(true);
  }
  return {
    paint,
    load,
    sleep,
    reset,
    rejoin,
    back,
    show,
    editing: editor,
    guard: () =>
      sending ||
      !!pending ||
      (!!model &&
        (!!model.goal.trim() ||
          !!model.title.trim() ||
          model.slots.some((s) => s.instruction !== starter(s.role)))),
    start: () => {
      if (mode !== "list" && mode !== "group") return;
      newPlan();
    },
  };
}
